// Beat snapping, ruler extent and loop handles for the arrangement timeline.
import type { Loop, Project } from '../../../core/schema.ts';
import { barTicks } from '../../../core/time.ts';

export function snapBeat(ticks: number, beat: number): number {
  return Math.max(0, Math.round(ticks / beat) * beat);
}

export function resizedRegionLength(start: number, end: number, beat: number): number {
  const earliestEnd = Math.ceil((start + beat) / beat) * beat;
  return Math.max(earliestEnd, snapBeat(end, beat)) - start;
}

export function timelineBars(project: Project, playhead: number): number {
  const bar = barTicks(project.meter);
  let end = project.loop.start + project.loop.length;
  for (const track of project.tracks) {
    for (const region of track.regions) end = Math.max(end, region.start + region.length);
  }
  return Math.max(project.bars, Math.ceil(end / bar), Math.floor(playhead / bar) + 1);
}

export function loopFromDrag(
  mode: 'draw' | 'move' | 'start' | 'end',
  loop: Loop,
  anchor: number,
  current: number,
  beat: number,
): Pick<Loop, 'start' | 'length'> {
  const delta = current - anchor;
  const end = loop.start + loop.length;

  switch (mode) {
    case 'draw': {
      const a = snapBeat(anchor, beat);
      const b = snapBeat(current, beat);
      return { start: Math.min(a, b), length: Math.max(beat, Math.abs(a - b)) };
    }
    case 'move':
      return { start: snapBeat(loop.start + delta, beat), length: loop.length };
    case 'start': {
      const start = Math.max(0, Math.min(end - beat, snapBeat(loop.start + delta, beat)));
      return { start, length: Math.max(beat, end - start) };
    }
    case 'end':
      return {
        start: loop.start,
        length: Math.max(beat, snapBeat(end + delta, beat) - loop.start),
      };
  }
}
