// Drive the lookahead scheduler and playhead from the same audio clock. Replace future
// reservations on edits, leaving sounding sources connected to persistent mixer channels.
import { PPQ } from '../../core/schema.ts';
import type { Plan, PlanTrack } from '../protocol.ts';
import type { AudioGraph, Voice } from './audio.ts';
import { type Samples, scheduleTrack } from './render.ts';
import { positionAt, secondsPerTick, windows } from './timing.ts';

const LOOKAHEAD = 0.12;
const empty: Plan = {
  version: -1,
  ppq: PPQ,
  tempoBpm: 120,
  meter: { numerator: 4, denominator: 4 },
  loop: { enabled: false, start: 0, length: 0 },
  tracks: [],
};

// A sender may rebuild the entire plan for a single edit. Mixer changes can be applied
// directly to the existing bus, even when all its note and clip objects are new.
function sameSources(old: PlanTrack | undefined, next: PlanTrack): boolean {
  if (!old || old.notes.length !== next.notes.length || old.audio.length !== next.audio.length)
    return false;
  return (
    (old.notes === next.notes ||
      next.notes.every((note, i) => {
        const prev = old.notes[i]!;
        return (
          note.start === prev.start &&
          note.length === prev.length &&
          note.pitch === prev.pitch &&
          note.velocity === prev.velocity
        );
      })) &&
    (old.audio === next.audio ||
      next.audio.every((clip, i) => {
        const prev = old.audio[i]!;
        return (
          clip.file === prev.file &&
          clip.start === prev.start &&
          clip.length === prev.length &&
          clip.offsetSec === prev.offsetSec &&
          clip.gainDb === prev.gainDb
        );
      }))
  );
}

export class Transport {
  private readonly clock: BaseAudioContext;
  private readonly graph: AudioGraph;
  private readonly samples: Samples;
  private readonly reportError: (error: unknown) => void;
  private readonly voices = new Set<Voice>();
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

  get ticks(): number {
    return Math.floor(this.position(this.clock.currentTime));
  }

  private anchor(tick: number, now: number) {
    this.anchorTick = tick;
    this.anchorTime = now;
    this.through = now;
  }

  private cancel(now: number, keep?: (voice: Voice) => boolean) {
    for (const voice of this.voices) {
      if (!voice.ended && keep?.(voice)) continue;
      if (!voice.ended) voice.stop(now);
      this.voices.delete(voice);
    }
  }

  private schedule(
    start: number,
    end: number,
    chase: ReadonlySet<string>,
    options: { file?: string; reserved?: ReadonlySet<string> } = {},
  ) {
    const { plan } = this;
    const { file, reserved } = options;
    const step = secondsPerTick(plan);
    const loop = plan.loop.enabled && plan.loop.length > 0;
    const cutAt = loop ? plan.loop.start + plan.loop.length : Infinity;
    // A late decode fills only this file's missed reservations. Its first buffer source
    // starts at the playhead's current file offset, even halfway through a clip.
    const tracks =
      file === undefined
        ? plan.tracks
        : plan.tracks.flatMap((track) => {
            const audio = track.audio.filter((clip) => clip.file === file);
            return audio.length ? [{ ...track, audio, notes: [] }] : [];
          });
    let first = true;
    for (const window of windows(
      plan,
      this.anchorTick,
      start - this.anchorTime,
      end - this.anchorTime,
    )) {
      const when = this.anchorTime + window.elapsed;
      const wrapped = loop && window.from === plan.loop.start;
      for (const track of tracks) {
        if (reserved?.has(track.id)) {
          this.graph.automate(track, window.from, window.to, when, step);
          continue;
        }
        const catchUp = wrapped || (first && (file !== undefined || chase.has(track.id)));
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
          if (this.playing)
            this.schedule(this.clock.currentTime, this.through, new Set(), { file });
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
    const previous = new Map(this.plan.tracks.map((track) => [track.id, track]));
    const unchanged = new Set(
      next.tracks.filter((t) => sameSources(previous.get(t.id), t)).map((t) => t.id),
    );
    const sameClock =
      this.plan.tempoBpm === next.tempoBpm &&
      this.plan.ppq === next.ppq &&
      this.plan.loop.enabled === next.loop.enabled &&
      this.plan.loop.start === next.loop.start &&
      this.plan.loop.length === next.loop.length;
    const reservedThrough = this.through;
    const retainWindow = this.playing && sameClock && reservedThrough > now;
    this.cancel(
      now,
      (voice) => unchanged.has(voice.trackId) && (retainWindow || voice.startTime < now),
    );
    this.plan = next;
    // Keep the original anchor for an unchanged clock: recalculating from a fractional
    // cursor on every edit can move an onset to the other side of a window boundary.
    if (!retainWindow) this.anchor(this.playing ? positionAt(next, tick, 0) : tick, now);
    this.graph.sync(next.tracks, this.position(now), now);
    this.preload();
    if (!this.playing) return;
    const changed = new Set(next.tracks.filter((t) => !unchanged.has(t.id)).map((t) => t.id));
    if (retainWindow) {
      this.schedule(now, reservedThrough, changed, { reserved: unchanged });
      this.fill();
    } else {
      this.fill(changed);
    }
  }

  fill(chase: ReadonlySet<string> = new Set()) {
    if (!this.playing) return;
    for (const voice of this.voices) if (voice.ended) this.voices.delete(voice);
    const now = this.clock.currentTime;
    if (now > this.through) {
      // The tab missed its entire lookahead. Restart at the live playhead instead of
      // queuing a burst of past beats on the audio thread.
      this.cancel(now);
      chase = new Set(this.plan.tracks.map((t) => t.id));
    }
    const end = now + LOOKAHEAD;
    this.schedule(Math.max(now, this.through), end, chase);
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
    if (this.playing) this.fill(new Set(this.plan.tracks.map((t) => t.id)));
  }

  dispose() {
    this.disposed = true;
    this.playing = false;
    this.cancel(this.clock.currentTime);
  }
}
