// Transport calculations shared by the lookahead scheduler and position reporting.
// Keep fractional ticks until a position is sent across the protocol.
import { PPQ } from '../../core/schema.ts';
import { ticksToSeconds } from '../../core/time.ts';
import type { Plan, PlanLine } from '../protocol.ts';

export function secondsPerTick(plan: Plan): number {
  return ticksToSeconds(PPQ, plan.tempoBpm) / plan.ppq;
}

// An audio-clock calculation may land a few ulps on either side of an integer tick.
// Stabilize that boundary so consecutive half-open windows schedule each onset once.
function clockTick(plan: Plan, anchorTick: number, elapsedSec: number): number {
  const tick = anchorTick + Math.max(0, elapsedSec) / secondsPerTick(plan);
  const nearest = Math.round(tick);
  return Math.abs(tick - nearest) <= Number.EPSILON * Math.max(1, Math.abs(tick)) * 4
    ? nearest
    : tick;
}

function wrap(tick: number, loop: Plan['loop']): number {
  if (!loop.enabled || loop.length <= 0 || tick < loop.start + loop.length) return tick;
  return loop.start + ((tick - loop.start) % loop.length);
}

export function positionAt(plan: Plan, anchorTick: number, elapsedSec: number): number {
  return wrap(clockTick(plan, anchorTick, elapsedSec), plan.loop);
}

/** Earliest onset to chase after a scheduling gap. A missed wrap restarts all overlapping events. */
export function missedOnsetsFrom(
  plan: Plan,
  anchorTick: number,
  elapsedStartSec: number,
  elapsedEndSec: number,
): number {
  const start = clockTick(plan, anchorTick, elapsedStartSec);
  const end = clockTick(plan, anchorTick, elapsedEndSec);
  const loop = plan.loop;
  const loopEnd = loop.start + loop.length;
  if (loop.enabled && loop.length > 0 && end >= loopEnd) {
    const lastWrap = loopEnd + Math.floor((end - loopEnd) / loop.length) * loop.length;
    if (start <= lastWrap) return -Infinity;
  }
  return wrap(start, loop);
}

export interface ScheduleWindow {
  /** Score ticks in [from, to). The loop end is excluded. */
  from: number;
  to: number;
  /** Audio-clock seconds elapsed since the transport anchor at the start of this window. */
  elapsed: number;
  /** True only at a return from the loop end to its start. */
  wrapped: boolean;
}

export function windows(
  plan: Plan,
  anchorTick: number,
  elapsedStartSec: number,
  elapsedEndSec: number,
): ScheduleWindow[] {
  const start = clockTick(plan, anchorTick, elapsedStartSec);
  const end = clockTick(plan, anchorTick, elapsedEndSec);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];

  const elapsed = Math.max(0, elapsedStartSec);
  const loop = plan.loop;
  if (!loop.enabled || loop.length <= 0) return [{ from: start, to: end, elapsed, wrapped: false }];

  const result: ScheduleWindow[] = [];
  const loopEnd = loop.start + loop.length;
  const step = secondsPerTick(plan);
  let cursor = start;
  while (cursor < end) {
    const from = wrap(cursor, loop);
    // Compute the boundary from the lap number, independently of the fractional cursor.
    const lap = Math.max(0, Math.floor((cursor - loop.start) / loop.length));
    const nextWrap = loopEnd + lap * loop.length;
    const wraps = nextWrap <= end;
    result.push({
      from,
      wrapped: cursor >= loopEnd && from === loop.start,
      to: wraps ? loopEnd : wrap(end, loop),
      elapsed: cursor === start ? elapsed : (cursor - anchorTick) * step,
    });
    if (!wraps || nextWrap <= cursor) break;
    cursor = nextWrap;
  }
  return result;
}

/** Shapes belong to the outgoing segment. At a step boundary the new point takes effect. */
export function lineValue(points: PlanLine['points'], tick: number, fallback: number): number {
  if (!points.length) return fallback;
  // Find the first point strictly after tick, including for lines with coincident points.
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (points[mid]!.at <= tick) low = mid + 1;
    else high = mid;
  }
  if (low === 0) return points[0]!.value;
  const left = points[low - 1]!;
  const right = points[low];
  if (!right || left.shape === 'step') return left.value;
  return left.value + ((tick - left.at) / (right.at - left.at)) * (right.value - left.value);
}
