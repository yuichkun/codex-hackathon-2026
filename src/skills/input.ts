// Project the score and a skill region's settings into plain data for one run.
// Only the receiving side attaches the time-dependent value reader and random sequence.
import {
  PPQ,
  type ControlValue,
  type CurvePoint,
  type Note,
  type Project,
  type RegionId,
} from '../core/schema.ts';
import { barTicks, beatTicks } from '../core/time.ts';
import type { Control, Controls, SkillContext, SkillInput, SkillNote } from './kit.ts';

export interface SkillInputData extends Omit<SkillInput<Controls>, 'value' | 'random'> {
  curves: Record<string, { points: CurvePoint[]; min: number; max: number }>;
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const unit = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;
const numericList = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(finite);

function readValue(control: Control, value: unknown): ControlValue {
  switch (control.kind) {
    case 'number':
    case 'seed':
      return finite(value) ? value : control.default;
    case 'pitch':
      return finite(value) &&
        Number.isInteger(value) &&
        value >= (control.min ?? 0) &&
        value <= (control.max ?? 127)
        ? value
        : control.default;
    case 'choice':
      return typeof value === 'string' && control.options.includes(value) ? value : control.default;
    case 'text':
      return typeof value === 'string' ? value : control.default;
    case 'toggle':
      return typeof value === 'boolean' ? value : control.default;
    case 'xy':
      return numericList(value) && value.length === 2 && value.every(unit)
        ? [...value]
        : [...control.default];
    case 'curve':
      return numericList(value) && value.every(unit) ? [...value] : [...control.default];
    case 'pitchSet':
      return numericList(value) && value.every((p) => Number.isInteger(p) && p >= 0 && p <= 11)
        ? [...value]
        : [...control.default];
    case 'steps': {
      const rows =
        Array.isArray(value) &&
        value.length === control.rows.length &&
        value.every(
          (row): row is boolean[] =>
            Array.isArray(row) &&
            row.length === control.steps &&
            row.every((step) => typeof step === 'boolean'),
        )
          ? value
          : control.default;
      return rows.map((row) => [...row]);
    }
  }
}

function skillNote(note: Note, offset = 0): SkillNote {
  const { pitch, start, length, velocity, startOffset, lengthOffset, spelling } = note;
  return {
    pitch,
    start: start + offset,
    length,
    velocity,
    startOffset,
    lengthOffset,
    ...(spelling === undefined ? {} : { spelling }),
  };
}

export function buildSkillInput(
  project: Project,
  region: RegionId,
  controls: Controls,
): SkillInputData {
  const regions = new Map(
    project.tracks.flatMap((track) =>
      track.regions.map((item) => [item.id, { track, item }] as const),
    ),
  );
  const target = regions.get(region);
  if (!target || target.item.kind !== 'notes' || target.item.source.kind !== 'skill') {
    throw new Error(`Expected a skill note region: ${region}`);
  }

  const { track, item } = target;
  const source = target.item.source;
  const values: SkillInputData['values'] = Object.create(null);
  const curves: SkillInputData['curves'] = Object.create(null);
  for (const [name, control] of Object.entries(controls)) {
    values[name] = readValue(control, source.values[name]);
    const points = source.curves[name];
    if (control.kind === 'number' && Array.isArray(points) && points.length > 0) {
      curves[name] = {
        min: control.min,
        max: control.max,
        points: points.map(({ at, value }) => ({ at, value })).sort((a, b) => a.at - b.at),
      };
    }
  }

  const surroundings: SkillContext['surroundings'] = [];
  const hasSolo = project.tracks.some((candidate) => candidate.solo);
  const targetEnd = item.start + item.length;
  for (const other of project.tracks) {
    if (other.id === track.id || other.mute || (hasSolo && !other.solo)) continue;
    const notes: SkillNote[] = [];
    for (const neighbor of other.regions) {
      if (neighbor.kind !== 'notes' || neighbor.mute) continue;
      const regionEnd = neighbor.start + neighbor.length;
      if (regionEnd <= item.start) continue;
      for (const note of neighbor.notes) {
        if (note.start >= neighbor.length) continue;
        // Match playback's piece-start and region-end limits, retaining written times for the skill.
        const playedStart = Math.max(0, neighbor.start + note.start + note.startOffset);
        const playedLength = Math.max(1, note.length + note.lengthOffset);
        const playedEnd = Math.min(regionEnd, playedStart + playedLength);
        if (playedStart < regionEnd && playedStart < targetEnd && playedEnd > item.start) {
          notes.push(skillNote(note, neighbor.start - item.start));
        }
      }
    }
    if (notes.length > 0) {
      notes.sort((a, b) => a.start - b.start);
      surroundings.push({ track: other.id, name: other.name, notes });
    }
  }

  const material: SkillNote[][] = [];
  for (const id of source.material) {
    const phrase = regions.get(id)?.item;
    if (phrase?.kind === 'notes') material.push(phrase.notes.map((note) => skillNote(note)));
  }

  return {
    values,
    curves,
    material,
    seed: source.seed,
    range: { length: item.length },
    context: {
      ppq: PPQ,
      tempoBpm: project.tempoBpm,
      meter: { ...project.meter },
      beatTicks: beatTicks(project.meter),
      barTicks: barTicks(project.meter),
      regionStart: item.start,
      track: { id: track.id, name: track.name, instrument: track.instrument?.plugin.name ?? null },
      surroundings,
    },
  };
}

// Dynamic controls have string keys; the concrete skill keeps its narrower number-control names.
export function makeSkillInput(
  data: SkillInputData,
): SkillInput<Controls> & { value(name: string, at: number): number } {
  const { curves, ...input } = data;
  let state = input.seed >>> 0;
  return {
    ...input,
    random() {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    },
    value(name: string, at: number) {
      const curve = Object.hasOwn(curves, name) ? curves[name] : undefined;
      if (!curve || curve.points.length === 0) {
        const value = input.values[name];
        if (typeof value !== 'number') throw new Error(`Expected a number control: ${name}`);
        return value;
      }
      const { points, min, max } = curve;
      const position = at / input.range.length;
      // Find the first point after the requested position. Hold the ends outside the line.
      let low = 0;
      let high = points.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (points[mid]!.at <= position) low = mid + 1;
        else high = mid;
      }
      const left = points[Math.max(0, low - 1)]!;
      const right = points[Math.min(points.length - 1, low)]!;
      const fraction = left === right ? 0 : (position - left.at) / (right.at - left.at);
      return Math.max(min, Math.min(max, left.value + (right.value - left.value) * fraction));
    },
  };
}
