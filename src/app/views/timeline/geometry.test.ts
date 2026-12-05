// Boundary cases for the timeline grid and its draggable loop band.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../../../core/fixtures.ts';
import { emptyProject, PPQ } from '../../../core/schema.ts';
import { barTicks } from '../../../core/time.ts';
import { loopFromDrag, resizedRegionLength, snapBeat, timelineBars } from './geometry.ts';

describe('timeline geometry', () => {
  const beat = PPQ / 2;
  const loop = { enabled: true, start: 2 * beat, length: 4 * beat };

  it('rounds to the nearest beat in the current meter and stops at the origin', () => {
    expect(snapBeat(-beat, beat)).toBe(0);
    expect(snapBeat(1.49 * beat, beat)).toBe(beat);
    expect(snapBeat(1.5 * beat, beat)).toBe(2 * beat);
  });

  it('snaps the right edge of an off-grid region and keeps at least one beat', () => {
    expect(resizedRegionLength(480, 1920, PPQ)).toBe(1440);
    expect(resizedRegionLength(480, 3000, PPQ)).toBe(2400);
    expect(resizedRegionLength(480, 0, PPQ)).toBe(1440);
    expect(resizedRegionLength(beat, 0, beat)).toBe(beat);
  });

  it('covers the last region, loop end and the bar containing the playhead', () => {
    const project = structuredClone(demoProject);
    project.meter = { numerator: 3, denominator: 8 };
    const bar = barTicks(project.meter);
    project.bars = 2;
    project.loop = { enabled: false, start: bar, length: bar * 20 };
    expect(timelineBars(project, 0)).toBe(21);
    project.loop.length = bar;
    // Both fixture regions end at 16 quarters: 10 full bars and part of the next.
    expect(timelineBars(project, 0)).toBe(11);
    expect(timelineBars(project, 13 * bar)).toBe(14);
    expect(timelineBars(emptyProject(), 0)).toBe(16);
  });

  it('draws the same band in either direction, with a one-beat minimum', () => {
    for (const [a, b] of [
      [2.1, 4.7],
      [4.7, 2.1],
    ] as const) {
      expect(loopFromDrag('draw', loop, a * beat, b * beat, beat)).toEqual({
        start: 2 * beat,
        length: 3 * beat,
      });
    }
    expect(loopFromDrag('draw', loop, -beat, 0, beat)).toEqual({ start: 0, length: beat });
  });

  it('moves from the original grab point and preserves even an off-grid duration', () => {
    const original = { ...loop, length: 2 * beat + 7 };
    expect(loopFromDrag('move', original, 2.8 * beat, 4.01 * beat, beat)).toEqual({
      start: 3 * beat,
      length: original.length,
    });
    expect(loopFromDrag('move', original, 3 * beat, -beat, beat)).toEqual({
      start: 0,
      length: original.length,
    });
  });

  it('resizes from either edge without crossing the stationary edge', () => {
    expect(loopFromDrag('start', loop, 2 * beat, -beat, beat)).toEqual({
      start: 0,
      length: 6 * beat,
    });
    expect(loopFromDrag('start', loop, 2 * beat, 8 * beat, beat)).toEqual({
      start: 5 * beat,
      length: beat,
    });
    expect(loopFromDrag('end', loop, 6 * beat, 8.4 * beat, beat)).toEqual({
      start: loop.start,
      length: 6 * beat,
    });
    expect(loopFromDrag('end', loop, 6 * beat, beat, beat)).toEqual({
      start: loop.start,
      length: beat,
    });
  });
});
