// Drive the lookahead scheduler and playhead from the same audio clock. Replace future
// reservations on edits, leaving sounding sources connected to persistent mixer channels.
import { PPQ } from '../../core/schema.ts';
import type { Plan, PlanAudio, PlanNote, PlanTrack } from '../protocol.ts';
import type { AudioGraph } from './audio.ts';
import { type Reservation, type Samples, type SourceIndices, scheduleTrack } from './render.ts';
import { missedOnsetsFrom, positionAt, secondsPerTick, windows } from './timing.ts';

interface TrackMatch {
  track: PlanTrack;
  notes: (number | undefined)[];
  audio: (number | undefined)[];
  skip: SourceIndices;
}

interface ScheduleOptions {
  chase?: boolean;
  file?: string;
  matches?: Map<string, TrackMatch>;
  keepWindow?: boolean;
  earliest?: number;
}

const LOOKAHEAD = 0.12;
const empty: Plan = {
  version: -1,
  ppq: PPQ,
  tempoBpm: 120,
  meter: { numerator: 4, denominator: 4 },
  loop: { enabled: false, start: 0, length: 0 },
  tracks: [],
};

// Match old indices to new ones by sound, including distinct occurrences of identical
// notes or clips. Plans crossing the engine boundary may contain all new objects.
function matchEvents<T>(
  previous: T[],
  next: T[],
  key: (event: T) => string,
): (number | undefined)[] {
  if (previous === next) return previous.map((_, i) => i);
  const indices = new Map<string, number[]>();
  for (let i = next.length - 1; i >= 0; i--) {
    const id = key(next[i]!);
    const bucket = indices.get(id);
    if (bucket) bucket.push(i);
    else indices.set(id, [i]);
  }
  return previous.map((event) => indices.get(key(event))?.pop());
}

const noteKey = (note: PlanNote) =>
  JSON.stringify([note.start, note.length, note.pitch, note.velocity]);
const clipKey = (clip: PlanAudio) =>
  JSON.stringify([clip.start, clip.length, clip.file, clip.offsetSec, clip.gainDb]);

function loopEnd(plan: Plan): number {
  return plan.loop.enabled && plan.loop.length > 0 ? plan.loop.start + plan.loop.length : Infinity;
}

export class Transport {
  private readonly clock: BaseAudioContext;
  private readonly graph: AudioGraph;
  private readonly samples: Samples;
  private readonly reportError: (error: unknown) => void;
  private readonly voices = new Set<Reservation>();
  private readonly loading = new Set<string>();
  private anchorTick = 0;
  private anchorTime = 0;
  private through = 0;
  private disposed = false;
  plan = empty;
  playing = false;

  constructor(
    clock: BaseAudioContext,
    graph: AudioGraph,
    samples: Samples,
    reportError: (error: unknown) => void,
  ) {
    this.clock = clock;
    this.graph = graph;
    this.samples = samples;
    this.reportError = reportError;
  }

  private position(now: number): number {
    return this.playing
      ? positionAt(this.plan, this.anchorTick, now - this.anchorTime)
      : this.anchorTick;
  }

  private missedOnsets(now: number): number {
    return missedOnsetsFrom(
      this.plan,
      this.anchorTick,
      this.through - this.anchorTime,
      now - this.anchorTime,
    );
  }

  get ticks(): number {
    return Math.floor(this.position(this.clock.currentTime));
  }

  private anchor(tick: number, now: number) {
    this.anchorTick = tick;
    this.anchorTime = now;
    this.through = now;
  }

  private cancel(now: number, keep?: (reservation: Reservation) => boolean) {
    for (const reservation of this.voices) {
      const { voice } = reservation;
      if (!voice.ended && keep?.(reservation)) continue;
      if (!voice.ended) voice.stop(now);
      this.voices.delete(reservation);
    }
  }

  private schedule(start: number, end: number, options: ScheduleOptions = {}) {
    const { plan } = this;
    const { file } = options;
    const step = secondsPerTick(plan);
    const cutAt = loopEnd(plan);
    let first = true;
    for (const window of windows(
      plan,
      this.anchorTick,
      start - this.anchorTime,
      end - this.anchorTime,
    )) {
      const when = this.anchorTime + window.elapsed;
      for (const track of plan.tracks) {
        if (file !== undefined && !track.audio.some((clip) => clip.file === file)) continue;
        const catchUp = window.wrapped || (first && (file !== undefined || options.chase === true));
        const skip = first || options.keepWindow ? options.matches?.get(track.id)?.skip : undefined;
        const voices = scheduleTrack(
          this.graph,
          this.samples,
          track,
          window.from,
          window.to,
          when,
          step,
          cutAt,
          catchUp,
          {
            file,
            pending: file === undefined ? this.loading : undefined,
            skip,
            earliest: first ? options.earliest : undefined,
          },
        );
        for (const voice of voices) this.voices.add(voice);
      }
      first = false;
    }
  }

  private preload() {
    const files = new Set(
      this.plan.tracks.flatMap((track) => track.audio.map((clip) => clip.file)),
    );
    for (const file of files) {
      if (this.loading.has(file) || this.samples.get(file)) continue;
      this.loading.add(file);
      void this.samples
        .load(file)
        .then(() => {
          if (!this.playing) return;
          const now = this.clock.currentTime;
          // Fill the missed window first, keeping pending files out until their own callback.
          if (now >= this.through) this.fill(now);
          this.schedule(now, this.through, { file });
        })
        .catch((error: unknown) => {
          if (
            !this.disposed &&
            this.plan.tracks.some((t) => t.audio.some((clip) => clip.file === file))
          ) {
            this.reportError(error);
          }
        })
        .finally(() => this.loading.delete(file));
    }
  }

  setPlan(next: Plan) {
    if (next.version <= this.plan.version) return;
    if (
      !(next.tempoBpm > 0 && next.ppq > 0 && secondsPerTick(next) > 0) ||
      !Number.isFinite(secondsPerTick(next))
    ) {
      throw new Error('The plan needs a positive tempo and tick resolution.');
    }
    const now = this.clock.currentTime;
    const tick = this.position(now);
    const sameClock =
      this.plan.tempoBpm === next.tempoBpm &&
      this.plan.ppq === next.ppq &&
      this.plan.loop.enabled === next.loop.enabled &&
      this.plan.loop.start === next.loop.start &&
      this.plan.loop.length === next.loop.length;
    const reservedThrough = this.through;
    const retainWindow = this.playing && sameClock && reservedThrough > now;
    const nextTick = this.playing ? positionAt(next, tick, 0) : tick;
    const processedThrough = this.playing && now >= reservedThrough ? this.missedOnsets(now) : tick;
    const matches = new Map<string, TrackMatch>();
    const previous = new Map(this.plan.tracks.map((track) => [track.id, track]));
    for (const track of next.tracks) {
      const old = previous.get(track.id);
      if (!this.playing || !old || tick !== nextTick) continue;
      const match: TrackMatch = {
        track,
        notes: matchEvents(old.notes, track.notes, noteKey),
        audio: matchEvents(old.audio, track.audio, clipKey),
        skip: { notes: new Set(), audio: new Set() },
      };
      for (const lane of ['notes', 'audio'] as const) {
        for (const index of match[lane]) {
          // Past onsets have already been processed, even if a short sample played
          // to its natural end and its Voice has disappeared. A seek or wrap can chase it again.
          if (
            index !== undefined &&
            (retainWindow || track[lane][index]!.start < processedThrough)
          ) {
            match.skip[lane].add(index);
          }
        }
      }
      matches.set(track.id, match);
    }
    this.cancel(now, (reservation) => {
      const { voice, lane } = reservation;
      const match = matches.get(voice.trackId);
      const index = match?.[lane][reservation.index];
      if (!match || index === undefined) return false;
      reservation.index = index;
      if (retainWindow) return true;

      if (voice.startTime > now || voice.endTime <= now) return false;
      const event = match.track[lane][index]!;
      const endTick = Math.min(event.start + event.length, loopEnd(next));
      if (tick < event.start || tick >= endTick) return false;
      if (!sameClock) voice.setEnd(now + (endTick - tick) * secondsPerTick(next));
      match.skip[lane].add(index);
      return true;
    });
    this.plan = next;
    // Keep the original anchor for an unchanged clock: recalculating from a fractional
    // cursor on every edit can move an onset to the other side of a window boundary.
    if (!retainWindow) this.anchor(nextTick, now);
    this.graph.sync(next.tracks, this.position(now), now);
    this.preload();
    if (!this.playing) return;
    if (retainWindow) {
      this.schedule(now, reservedThrough, { chase: true, matches, keepWindow: true });
      this.fill(now);
    } else {
      this.fill(now, { chase: true, matches });
    }
  }

  fill(now = this.clock.currentTime, options: ScheduleOptions = {}) {
    if (!this.playing) return;
    for (const reservation of this.voices)
      if (reservation.voice.ended) this.voices.delete(reservation);
    if (now > this.through) {
      // Catch up only on onsets the scheduler missed. Voices from the previous window
      // already played, and may still be ringing. A missed loop restart chases all tails.
      options = { chase: true, earliest: this.missedOnsets(now) };
    }
    const end = now + LOOKAHEAD;
    this.schedule(Math.max(now, this.through), end, options);
    this.through = end;
  }

  play() {
    if (this.playing) return;
    this.playing = true;
    this.seek(this.anchorTick);
  }

  stop() {
    const now = this.clock.currentTime;
    this.anchor(this.position(now), now);
    this.playing = false;
    this.cancel(now);
    this.graph.sync(this.plan.tracks, this.anchorTick, now);
  }

  seek(tick: number) {
    const now = this.clock.currentTime;
    this.cancel(now);
    this.anchor(this.playing ? positionAt(this.plan, tick, 0) : tick, now);
    this.graph.sync(this.plan.tracks, this.anchorTick, now);
    if (this.playing) this.fill(now, { chase: true });
  }

  dispose() {
    this.disposed = true;
    this.playing = false;
    this.cancel(this.clock.currentTime);
  }
}
