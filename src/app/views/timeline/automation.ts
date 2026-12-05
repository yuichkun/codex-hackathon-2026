// Target-specific scales and the shape of an automation curve on the timeline.
import type { LinePoint, LineTarget, Track } from '../../../core/schema.ts';

export const lineScale = {
  volume: { min: -60, max: 12, step: 0.1 },
  pan: { min: -1, max: 1, step: 0.01 },
  param: { min: 0, max: 1, step: 0.01 },
  controller: { min: 0, max: 127, step: 1 },
};

export function lastAutomationTick(tracks: Track[]): number {
  let last = 0;
  for (const track of tracks) {
    for (const line of track.lines) last = Math.max(last, line.points.at(-1)?.at ?? 0);
  }
  return last;
}

export function automationLabel(target: LineTarget): string {
  switch (target.kind) {
    case 'volume':
      return 'Volume';
    case 'pan':
      return 'Pan';
    case 'param':
      return `${target.slot} · ${target.param}`;
    case 'controller':
      return `MIDI CC ${target.controller}`;
  }
}

export function snapValue(value: number, kind: LineTarget['kind']): number {
  const { min, max, step } = lineScale[kind];
  return Number(Math.max(min, Math.min(max, Math.round(value / step) * step)).toFixed(2));
}

export function automationPath(
  points: LinePoint[],
  scale: number,
  width: number,
  y: (value: number) => number,
): string {
  if (!points.length) return '';
  // Values hold outside the point range. A step holds until the next point.
  const first = points[0]!;
  let path = `M0 ${y(first.value)} H${first.at * scale}`;
  for (let i = 1; i < points.length; i++) {
    const point = points[i]!;
    const x = point.at * scale;
    path +=
      points[i - 1]!.shape === 'step' ? ` H${x} V${y(point.value)}` : ` L${x} ${y(point.value)}`;
  }
  return path + ` H${Math.max(width, points[points.length - 1]!.at * scale)}`;
}
