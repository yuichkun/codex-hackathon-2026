// Render a local one-shot kit through the engine's audio clips. The project keeps its
// editable MIDI notes. The caller supplies file references for the current host.
import type { Plan, PlanAudio, PlanNote } from '../engine/protocol.ts';
import { secondsPerTick } from '../engine/fake/timing.ts';

export interface LocalDrumSample {
  file: string;
  offsetSec: number;
  /** Playable duration after trimming, measured from offsetSec. */
  durationSec: number;
  /** Sample gain before the MIDI velocity and track mixer are applied. */
  gainDb: number;
}

export type LocalDrumKit = Readonly<Partial<Record<number, LocalDrumSample>>>;

export function withLocalDrumKit(plan: Plan, trackId: string, kit: LocalDrumKit): Plan {
  const track = plan.tracks.find((item) => item.id === trackId);
  if (!track) return plan;

  const step = secondsPerTick(plan);
  const notes: PlanNote[] = [];
  const hits: PlanAudio[] = [];
  for (const note of track.notes) {
    const sample = kit[note.pitch];
    if (!sample) {
      notes.push(note);
      continue;
    }
    if (note.velocity <= 0 || sample.gainDb === -Infinity) continue;
    hits.push({
      file: sample.file,
      start: note.start,
      // A drum hit rings for the sample's trimmed duration regardless of the MIDI gate.
      length: Math.max(1, Math.round(sample.durationSec / step)),
      offsetSec: sample.offsetSec,
      gainDb: sample.gainDb + 20 * Math.log10(note.velocity / 127),
    });
  }
  if (notes.length === track.notes.length) return plan;

  const replacement = { ...track, notes, audio: [...track.audio, ...hits] };
  return { ...plan, tracks: plan.tracks.map((item) => (item === track ? replacement : item)) };
}
