// Check elapsed-time scheduling and mixer lines without using a browser or audio device.
import { describe, expect, it } from 'vite-plus/test';
import type { Plan, PlanLine } from '../protocol.ts';
import { lineValue, missedOnsetsFrom, positionAt, secondsPerTick, windows } from './timing.ts';

const plan: Plan = {
  version: 1,
  ppq: 100,
  tempoBpm: 60,
  meter: { numerator: 4, denominator: 4 },
  loop: { enabled: true, start: 50, length: 100 },
  tracks: [],
};

describe('transport windows', () => {
  it('converts at plan resolution and tempo, retaining sub-tick precision', () => {
    expect(secondsPerTick({ ...plan, tempoBpm: 120 })).toBe(0.005);
    expect(positionAt(plan, 4, 0.025)).toBe(6.5);
    expect(positionAt(plan, 0, 0.125)).toBe(12.5);
    expect(positionAt(plan, 0, 1.5)).toBe(50);
    expect(positionAt(plan, 325, 0.25)).toBe(50);
  });

  it('includes the lead-in once, then splits each lap at its exact audio time', () => {
    expect(windows(plan, 25, 0, 3.5)).toEqual([
      { from: 25, to: 150, elapsed: 0, wrapped: false },
      { from: 50, to: 150, elapsed: 1.25, wrapped: true },
      { from: 50, to: 150, elapsed: 2.25, wrapped: true },
      { from: 50, to: 75, elapsed: 3.25, wrapped: true },
    ]);
  });

  it('starts a window on the next lap when the previous window ended at the wrap', () => {
    expect(windows(plan, 100, 0.125, 0.5)).toEqual([
      { from: 112.5, to: 150, elapsed: 0.125, wrapped: false },
    ]);
    expect(windows(plan, 100, 0.5, 0.625)).toEqual([
      { from: 50, to: 62.5, elapsed: 0.5, wrapped: true },
    ]);
    expect(windows(plan, 325, 0, 0.5)).toEqual([
      { from: 125, to: 150, elapsed: 0, wrapped: false },
      { from: 50, to: 75, elapsed: 0.25, wrapped: true },
    ]);
  });

  it('keeps adjacent fractional windows contiguous even after many laps', () => {
    const musical = { ...plan, tempoBpm: 137, ppq: 960 };
    const afterManyLaps = (150 + 100 * 377) * secondsPerTick(musical);
    const first = windows(musical, 0, afterManyLaps - 0.005, afterManyLaps);
    const second = windows(musical, 0, afterManyLaps, afterManyLaps + 0.005);
    const third = windows(musical, 0, afterManyLaps + 0.005, afterManyLaps + 0.01);
    expect(first).toHaveLength(1);
    expect(first[0]!.to).toBe(150);
    expect(second[0]!.from).toBe(50);
    expect(second[0]!.to).toBe(third[0]!.from);
    expect(positionAt(musical, 0, afterManyLaps)).toBe(50);
  });

  it('catches up from the first missed tick, or chases all tails at a missed loop restart', () => {
    expect(missedOnsetsFrom(plan, 0, 0.5, 1)).toBe(50);
    expect(missedOnsetsFrom(plan, 0, 1.4, 1.5)).toBe(-Infinity);
    expect(missedOnsetsFrom(plan, 0, 1.5, 1.51)).toBe(-Infinity);
    expect(missedOnsetsFrom(plan, 0, 1.6, 2.4)).toBe(60);
    expect(missedOnsetsFrom(plan, 0, 1.6, 20000)).toBe(-Infinity);
  });

  it('schedules an unlooped range once and ignores empty or reversed intervals', () => {
    const off = { ...plan, loop: { ...plan.loop, enabled: false } };
    expect(windows(off, 300, 0, 1)).toEqual([{ from: 300, to: 400, elapsed: 0, wrapped: false }]);
    expect(windows({ ...plan, loop: { ...plan.loop, length: 0 } }, 300, 0, 1)).toEqual(
      windows(off, 300, 0, 1),
    );
    expect(windows(plan, 0, 1, 1)).toEqual([]);
    expect(windows(plan, 0, 2, 1)).toEqual([]);
  });
});

describe('mixer automation', () => {
  const points: PlanLine['points'] = [
    { at: 10, value: -30 },
    { at: 30, value: -10, shape: 'step' },
    { at: 50, value: -20 },
  ];

  it('holds endpoint values outside the line and uses the track value for an empty line', () => {
    expect(lineValue([], 10, 7)).toBe(7);
    expect(lineValue(points, -5, 0)).toBe(-30);
    expect(lineValue(points, 51, 0)).toBe(-20);
  });

  it('uses the outgoing shape and updates at the exact next point', () => {
    expect(lineValue(points, 20, 0)).toBe(-20);
    expect(lineValue(points, 29.5, 0)).toBe(-10.5);
    expect(lineValue(points, 30, 0)).toBe(-10);
    expect(lineValue(points, 49.5, 0)).toBe(-10);
    expect(lineValue(points, 50, 0)).toBe(-20);
  });
});
