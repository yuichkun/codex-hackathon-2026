// Exercise the value, time, and ordering rules shared by the curve editor's input methods.
import { describe, expect, it, vi } from 'vite-plus/test';
import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { number } from '../kit.ts';
import NumberCurve, { boundPoint, midpoint, orderedPoints, replacePoint } from './NumberCurve.vue';

const control = number({ label: 'Offset', min: -1, max: 1, step: 0.1, default: 0.3 });

describe('number automation points', () => {
  it.each([
    { saved: [8, 8], displayed: [4, 4], tops: [0, 0] },
    { saved: [-1, 2.5], displayed: [1, 2.5], tops: [100, 50] },
  ])(
    'shows saved values $saved inside the current range without writing them back',
    async ({ saved, displayed, tops }) => {
      const points = saved.map((value, at) => ({ at, value }));
      const onChange = vi.fn();
      const density = number({ label: 'Density', min: 1, max: 4, step: 1, default: 2 });
      const html = await renderToString(h(NumberCurve, { control: density, points, onChange }));
      const handles = html.match(/<button\b[^>]*data-index="\d+"[^>]*>/g) ?? [];
      expect(handles).toHaveLength(2);
      for (const [index, handle] of handles.entries()) {
        expect(handle).toContain(`top:${tops[index]}%`);
        expect(handle).toContain(`value ${displayed[index]}"`);
      }
      expect(onChange).not.toHaveBeenCalled();
      expect(points.map((point) => point.value)).toEqual(saved);
    },
  );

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

  it('moves the halfway point onto the three-quarter point after 25 keyboard nudges', () => {
    let points = [
      { at: 0, value: 0 },
      { at: 1, value: 0 },
    ];
    for (let i = 0; i < 3; i++) {
      points = replacePoint(points, points.length, midpoint(control, points));
    }
    let selected = points.findIndex((p) => p.at === 0.5);
    for (let i = 0; i < 25; i++) {
      const moved = boundPoint(control, points[selected]!.at + 0.01, 0.8);
      points = replacePoint(points, selected, moved);
      selected = points.indexOf(moved);
      expect(selected).toBeGreaterThanOrEqual(0);
    }
    expect(points.map((p) => p.at)).toEqual([0, 0.25, 0.75, 1]);
    expect(points[selected]?.value).toBe(0.8);
  });

  it('reads legacy floating-point duplicates once and preserves unrelated high-precision positions', () => {
    const exact = { at: 0.1234567890123456, value: 0 };
    const nearby = { at: exact.at + 1e-11, value: 1 };
    const legacy = [
      nearby,
      { at: 0.75, value: 0.2 },
      exact,
      { at: 0.7500000000000002, value: 0.4 },
    ];
    expect(orderedPoints(legacy)).toEqual([exact, nearby, { at: 0.75, value: 0.4 }]);
    expect(replacePoint(legacy, 2, { at: 0.75, value: 0.6 })).toEqual([
      nearby,
      { at: 0.75, value: 0.6 },
    ]);
    expect(boundPoint(control, exact.at, 1).at).toBe(exact.at);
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
