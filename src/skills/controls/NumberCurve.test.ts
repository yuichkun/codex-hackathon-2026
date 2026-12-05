// Exercise the value, time, and ordering rules shared by the curve editor's input methods.
import { describe, expect, it } from 'vite-plus/test';
import { number } from '../kit.ts';
import { boundPoint, midpoint, replacePoint } from './NumberCurve.vue';

const control = number({ label: 'Offset', min: -1, max: 1, step: 0.1, default: 0.3 });

describe('number automation points', () => {
  it('clamps both axes and snaps values to steps relative to the minimum', () => {
    expect(boundPoint(control, -0.2, 3)).toEqual({ at: 0, value: 1 });
    expect(boundPoint(control, 1.1, -2)).toEqual({ at: 1, value: -1 });
    expect(boundPoint({ ...control, min: 0.05 }, 0.7, 0.34)).toEqual({ at: 0.7, value: 0.35 });
  });

  it('keeps moved points in order and replaces a point at the same time', () => {
    const start = Object.freeze({ at: 0, value: 0 });
    const middle = Object.freeze({ at: 0.5, value: 0.8 });
    const end = Object.freeze({ at: 1, value: -1 });
    const original = Object.freeze([start, middle, end]);
    const moved = { at: 0.75, value: 0.5 };
    expect(replacePoint(original, 0, moved)).toEqual([middle, moved, end]);
    const replacement = { at: 0.5, value: 1 };
    expect(replacePoint(original, 2, replacement)).toEqual([start, replacement]);
    expect(original).toEqual([start, middle, end]);
  });

  it('interpolates halfway across the widest gap', () => {
    const points = [
      { at: 0, value: -1 },
      { at: 0.25, value: 0 },
      { at: 1, value: 1 },
    ];
    expect(midpoint(control, points)).toEqual({ at: 0.625, value: 0.5 });
  });

  it('holds the nearest value outside a lone point and uses the default for an empty line', () => {
    expect(midpoint(control, [{ at: 0.25, value: 0.6 }])).toEqual({ at: 0.625, value: 0.6 });
    expect(midpoint(control, [])).toEqual({ at: 0.5, value: 0.3 });
  });
});
