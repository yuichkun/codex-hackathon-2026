// Load each sample once and schedule score events on a shared Web Audio graph.
// Live windows and offline renders differ only in their time range and clock.
import type { EngineCommand, EngineEvent, Plan, PlanTrack } from '../protocol.ts';
import { AudioGraph, type Voice } from './audio.ts';
import { secondsPerTick } from './timing.ts';

export class Samples {
  private readonly context: Pick<BaseAudioContext, 'decodeAudioData' | 'sampleRate'>;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly pending = new Map<string, Promise<AudioBuffer>>();

  constructor(context: Pick<BaseAudioContext, 'decodeAudioData' | 'sampleRate'>) {
    this.context = context;
  }

  get sampleRate(): number {
    return this.context.sampleRate;
  }

  get(file: string): AudioBuffer | undefined {
    return this.buffers.get(file);
  }

  load(file: string): Promise<AudioBuffer> {
    const buffer = this.buffers.get(file);
    if (buffer) return Promise.resolve(buffer);
    const pending = this.pending.get(file);
    if (pending) return pending;

    const request = fetch(file)
      .then(async (response) => {
        if (!response.ok)
          throw new Error(`Could not load audio (HTTP ${response.status}): ${file}`);
        const decoded = await this.context.decodeAudioData(await response.arrayBuffer());
        this.buffers.set(file, decoded);
        return decoded;
      })
      .finally(() => this.pending.delete(file));
    this.pending.set(file, request);
    return request;
  }
}

// Only seek, initial play, and loop restarts need to scan notes that began before this window.
function firstOnset(notes: PlanTrack['notes'], from: number): number {
  let low = 0;
  let high = notes.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (notes[mid]!.start < from) low = mid + 1;
    else high = mid;
  }
  return low;
}

// The transport remaps a reservation's index when a plan edit moves its event.
export interface Reservation {
  voice: Voice;
  lane: 'notes' | 'audio';
  index: number;
}

export type SourceIndices = Record<Reservation['lane'], Set<number>>;

/** New onsets belong to [from, to); their tails may extend to cutAt (a loop or render end). */
export function scheduleTrack(
  graph: Pick<AudioGraph, 'automate' | 'note' | 'sample'>,
  samples: Pick<Samples, 'get'>,
  track: PlanTrack,
  from: number,
  to: number,
  when: number,
  step: number,
  cutAt: number,
  chase: boolean,
  options: {
    file?: string;
    pending?: ReadonlySet<string>;
    skip?: SourceIndices;
    earliest?: number;
  } = {},
): Reservation[] {
  const voices: Reservation[] = [];
  graph.automate(track, from, to, when, step);
  const timeAt = (tick: number) => when + (tick - from) * step;

  const notes = options.file === undefined ? track.notes : [];
  const earliest = chase ? (options.earliest ?? -Infinity) : from;
  for (let i = firstOnset(notes, earliest); i < notes.length; i++) {
    const note = notes[i]!;
    if (note.start >= to) break;
    if (options.skip?.notes.has(i)) continue;
    const start = Math.max(from, note.start);
    const end = Math.min(note.start + note.length, cutAt);
    if (end > start) {
      const voice = graph.note(track.id, note.pitch, note.velocity, timeAt(start), timeAt(end));
      voices.push({ voice, lane: 'notes', index: i });
    }
  }

  for (const [index, clip] of track.audio.entries()) {
    if (options.file !== undefined && clip.file !== options.file) continue;
    if (options.pending?.has(clip.file) || options.skip?.audio.has(index)) continue;
    if (clip.start >= to || clip.start < earliest) continue;
    const start = Math.max(from, clip.start);
    const end = Math.min(clip.start + clip.length, cutAt);
    if (end <= start) continue;
    const buffer = samples.get(clip.file);
    if (!buffer) continue;
    const offset = clip.offsetSec + (start - clip.start) * step;
    const duration = Math.min((end - start) * step, buffer.duration - offset);
    if (duration > 0) {
      const voice = graph.sample(track.id, buffer, offset, clip.gainDb, timeAt(start), duration);
      voices.push({ voice, lane: 'audio', index });
    }
  }
  return voices;
}

export function measure(
  buffer: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'getChannelData'>,
): {
  peakDb: number;
  rmsDb: number;
} {
  let peak = 0;
  let sumSquares = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    for (const sample of buffer.getChannelData(channel)) {
      peak = Math.max(peak, Math.abs(sample));
      sumSquares += sample * sample;
    }
  }
  const samples = buffer.numberOfChannels * buffer.length;
  const rms = samples === 0 ? 0 : Math.sqrt(sumSquares / samples);
  const db = (amplitude: number) => Math.max(-120, 20 * Math.log10(amplitude));
  return { peakDb: db(peak), rmsDb: db(rms) };
}

export async function renderPlan(
  plan: Plan,
  command: Extract<EngineCommand, { cmd: 'render' }>,
  samples: Samples,
): Promise<Extract<EngineEvent, { ev: 'rendered' }>> {
  const step = secondsPerTick(plan);
  const seconds = command.length * step;
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(command.start)) {
    throw new Error('Invalid audio render range');
  }
  const reply = { ev: 'rendered' as const, re: command.id, file: command.file, seconds };
  if (seconds === 0) return { ...reply, peakDb: -120, rmsDb: -120 };

  const from = command.start;
  const to = from + command.length;
  const solo = plan.tracks.some((track) => track.solo);
  const selected = command.tracks && new Set(command.tracks);
  const audible = plan.tracks.filter(
    (track) => !track.mute && (!solo || track.solo) && (!selected || selected.has(track.id)),
  );
  const files = new Set<string>();
  for (const track of audible) {
    for (const clip of track.audio) {
      if (clip.start < to && clip.start + clip.length > from) files.add(clip.file);
    }
  }
  await Promise.all(Array.from(files, (file) => samples.load(file)));

  const context = new OfflineAudioContext(
    2,
    Math.ceil(seconds * samples.sampleRate),
    samples.sampleRate,
  );
  const graph = new AudioGraph(context);
  try {
    graph.sync(audible, from, 0);
    for (const track of audible) scheduleTrack(graph, samples, track, from, to, 0, step, to, true);
    return { ...reply, ...measure(await context.startRendering()) };
  } finally {
    graph.dispose();
  }
}
