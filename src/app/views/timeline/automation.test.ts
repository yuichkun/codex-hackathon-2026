// The timeline must draw what the engine hears, in the target's units.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../../../core/fixtures.ts';
import type { LinePoint } from '../../../core/schema.ts';
import { automationLabel, automationPath, lastAutomationTick, snapValue } from './automation.ts';

describe('automation drawing', () => {
  it('keeps automation points beyond the last region within the timeline', () => {
    expect(lastAutomationTick([])).toBe(0);
    const tracks = structuredClone(demoProject.tracks);
    tracks[0]!.lines = [{ target: { kind: 'pan' }, points: [] }];
    tracks[1]!.lines = [
      {
        target: { kind: 'volume' },
        points: [
          { at: 0, value: 0 },
          { at: 90_000, value: -4 },
        ],
      },
      { target: { kind: 'pan' }, points: [{ at: 960, value: 1 }] },
    ];
    expect(lastAutomationTick(tracks)).toBe(90_000);
  });

  it('labels plugin slots and MIDI controllers distinctly', () => {
    expect(automationLabel({ kind: 'controller', controller: 64 })).toBe('MIDI CC 64');
    expect(automationLabel({ kind: 'param', slot: 's1', param: 'cutoff' })).toBe('s1 · cutoff');
  });

  it('clamps to each target range and draws integer MIDI values', () => {
    expect(snapValue(-72, 'volume')).toBe(-60);
    expect(snapValue(20, 'volume')).toBe(12);
    expect(snapValue(-1.2, 'pan')).toBe(-1);
    expect(snapValue(1.03, 'param')).toBe(1);
    expect(snapValue(0.126, 'param')).toBe(0.13);
    expect(snapValue(97.6, 'controller')).toBe(98);
    expect(snapValue(137, 'controller')).toBe(127);
  });

  it('holds before and after and uses the starting point shape for each segment', () => {
    const points: LinePoint[] = [
      { at: 2, value: 1, shape: 'step' },
      { at: 5, value: 7 },
      { at: 7, value: 3 },
    ];
    expect(automationPath(points, 2, 20, (v) => v)).toBe('M0 1 H4 H10 V7 L14 3 H20');
    expect(automationPath([], 1, 1, (v) => v)).toBe('');
  });
});
