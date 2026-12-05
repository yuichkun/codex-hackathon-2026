// Capture the requested loop before generation. Build the edit against the current
// project's ID counters so a new track and its clip form a single history step.
import type { Op, Transaction } from '../core/ops.ts';
import type { AudioRef, Loop, Project, TrackId } from '../core/schema.ts';
import { formatPosition, ticksToSeconds } from '../core/time.ts';

export function generationRange(project: Project) {
  const { start, length } = project.loop;
  const durationSec = ticksToSeconds(length, project.tempoBpm);
  const at = (tick: number) =>
    formatPosition(tick, project.meter)
      .replace(/\.1\.0$/, '')
      .replace(/\.0$/, '');
  const label = `Bars ${at(start)}–${at(start + length)} · ${durationSec.toFixed(1)} s`;
  return { start, length, durationSec, label };
}

export function generatedAudioTransaction(
  project: Project,
  range: Pick<Loop, 'start' | 'length'>,
  track: TrackId | undefined,
  prompt: string,
  audio: AudioRef,
): Transaction {
  const ops: Op[] = [];
  if (track === undefined) {
    track = `t${project.nextId.t ?? 1}`;
    ops.push({ op: 'addTrack', name: 'Generated' });
  }
  ops.push({
    op: 'addAudioRegion',
    track,
    start: range.start,
    length: range.length,
    name: [...prompt].slice(0, 24).join(''),
    audio,
  });
  return { author: { kind: 'human' }, label: 'Generate loop audio', ops };
}
