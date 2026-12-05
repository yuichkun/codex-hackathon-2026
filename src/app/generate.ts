// Capture the selected region and its loop overlap before rendering. Place the
// returned full-length take beside the original as a single human edit.
import type { Transaction } from '../core/ops.ts';
import type { AudioRef, Project, RegionId, Ticks, TrackId } from '../core/schema.ts';
import { ticksToSeconds } from '../core/time.ts';

export type RestyleIntent =
  | { kind: 'cover'; prompt: string; strength: number }
  | { kind: 'repaint'; prompt: string };

export type RestylePhase = 'idle' | 'rendering' | 'generating' | 'done';

export interface RestyleTarget {
  regionId: RegionId;
  trackId: TrackId;
  trackName: string;
  start: Ticks;
  length: Ticks;
  durationSec: number;
  tooLong: boolean;
  bpm: number;
  label: string;
  repaint?: { startSec: number; endSec: number };
}

export function restyleTarget(
  project: Project,
  regionId: RegionId | undefined,
): RestyleTarget | undefined {
  if (!regionId) return;
  for (const track of project.tracks) {
    const region = track.regions.find((item) => item.id === regionId);
    if (!region) continue;
    const { start, length } = region;
    const seconds = (ticks: Ticks) => ticksToSeconds(ticks, project.tempoBpm);
    const overlapStart = Math.max(start, project.loop.start);
    const overlapEnd = Math.min(start + length, project.loop.start + project.loop.length);
    const durationSec = seconds(length);
    return {
      regionId,
      trackId: track.id,
      trackName: track.name,
      start,
      length,
      durationSec,
      tooLong: durationSec > 60,
      bpm: Math.round(project.tempoBpm),
      label: `${track.name} · ${region.name || region.id} · ${durationSec.toFixed(1)} s`,
      repaint:
        overlapStart < overlapEnd
          ? { startSec: seconds(overlapStart - start), endSec: seconds(overlapEnd - start) }
          : undefined,
    };
  }
}

export function restyleTransaction(
  project: Project,
  target: RestyleTarget,
  prompt: string,
  audio: AudioRef,
): Transaction {
  return {
    author: { kind: 'human' },
    label: 'Restyle region',
    ops: [
      { op: 'addTrack', name: `${target.trackName} · AI` },
      {
        op: 'addAudioRegion',
        track: `t${project.nextId.t ?? 1}`,
        start: target.start,
        length: target.length,
        name: [...prompt].slice(0, 24).join(''),
        audio,
      },
    ],
  };
}
