// Read one operation in the AI's units and return an independent, typed store intent.
// The store validates project-dependent rules and allocates IDs when it commits the transaction.
import type { Op } from '../core/ops.ts';
import { PPQ, type ControlValue, type LineTarget } from '../core/schema.ts';
import { parsePitch, quartersToTicks, ticksToSeconds } from '../core/time.ts';

type Reader<T> = (value: unknown, path: string) => T;
type Fields = Record<string, Reader<unknown>>;
type ReadFields<F extends Fields> = { [K in keyof F]: ReturnType<F[K]> };

function invalid(path: string, expectation: string): never {
  throw new Error(`${path} must be ${expectation}.`);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return invalid(path, 'an object');
  }
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return invalid(path, 'a plain object');
  return value as Record<string, unknown>;
}

const string: Reader<string> = (value, path) =>
  typeof value === 'string' ? value : invalid(path, 'a string');
const number: Reader<number> = (value, path) =>
  typeof value === 'number' && Number.isFinite(value) ? value : invalid(path, 'a finite number');
const boolean: Reader<boolean> = (value, path) =>
  typeof value === 'boolean' ? value : invalid(path, 'true or false');

const ticks: Reader<number> = (value, path) => {
  const result = quartersToTicks(number(value, path));
  return Number.isSafeInteger(result) ? result : invalid(path, 'a representable time in quarters');
};

const pitch: Reader<number> = (value, path) => {
  let midi = value;
  if (typeof value === 'string') {
    try {
      midi = parsePitch(value);
    } catch {
      return invalid(path, 'a note name such as C4 or a MIDI note number from 0 to 127');
    }
  }
  return typeof midi === 'number' && Number.isInteger(midi) && midi >= 0 && midi <= 127
    ? midi
    : invalid(path, 'a pitch in the MIDI range 0 to 127');
};

function oneOf<const T extends string | number>(...options: T[]): Reader<T> {
  return (value, path) => {
    const option = options.find((candidate) => candidate === value);
    return option ?? invalid(path, `one of ${options.join(', ')}`);
  };
}

function nullable<T>(read: Reader<T>): Reader<T | null> {
  return (value, path) => (value === null ? null : read(value, path));
}

function list<T>(read: Reader<T>): Reader<T[]> {
  return (value, path) => {
    if (!Array.isArray(value)) return invalid(path, 'an array');
    return Array.from(value, (item: unknown, i) => read(item, `${path}[${i}]`));
  };
}

function dictionary<T>(read: Reader<T>): Reader<Record<string, T>> {
  return (value, path) =>
    Object.fromEntries(
      Object.entries(record(value, path)).map(([key, item]) => [key, read(item, `${path}.${key}`)]),
    );
}

function object<R extends Fields, O extends Fields = Record<never, never>>(
  required: R,
  optional?: O,
): Reader<ReadFields<R> & Partial<ReadFields<O>>> {
  return (value, path) => {
    const input = record(value, path);
    for (const key of Object.keys(input)) {
      if (!Object.hasOwn(required, key) && !(optional && Object.hasOwn(optional, key))) {
        throw new Error(`${path} does not accept the field "${key}".`);
      }
    }
    const result: Record<string, unknown> = {};
    for (const [key, read] of Object.entries(required)) {
      if (!Object.hasOwn(input, key)) throw new Error(`${path} requires the field "${key}".`);
      result[key] = read(input[key], `${path}.${key}`);
    }
    for (const [key, read] of Object.entries(optional ?? {})) {
      if (Object.hasOwn(input, key)) result[key] = read(input[key], `${path}.${key}`);
    }
    // Each declared field above was read using the reader that determines its output type.
    return result as ReadFields<R> & Partial<ReadFields<O>>;
  };
}

const control: Reader<ControlValue> = (value, path) => {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return number(value, path);
  if (!Array.isArray(value)) {
    return invalid(path, 'a number, string, boolean, number array, or boolean grid');
  }
  return Array.isArray(value[0]) ? list(list(boolean))(value, path) : list(number)(value, path);
};

const normalized: Reader<number> = (value, path) => {
  const result = number(value, path);
  return result >= 0 && result <= 1 ? result : invalid(path, 'a number from 0 to 1');
};

const track = { track: string };
const region = { region: string };
const slot = { ...track, slot: string };
const meter = object({ numerator: number, denominator: oneOf(2, 4, 8, 16) });
const loop = object({}, { enabled: boolean, start: ticks, length: ticks });
const plugin = object(
  { format: oneOf('VST3', 'AU'), uid: string, name: string },
  { vendor: string },
);
const written = { pitch, start: ticks, length: ticks };
const played = { velocity: number, startOffset: ticks, lengthOffset: ticks };
const notes = list(object(written, { ...played, spelling: string }));
const patches = list(object({ id: string }, { ...written, ...played, spelling: nullable(string) }));
const controllers = list(object({ at: ticks, controller: number, value: number }));
const points = list(object({ at: ticks, value: number }, { shape: oneOf('linear', 'step') }));

const target: Reader<LineTarget> = (value, path) => {
  const kind = record(value, path).kind;
  switch (kind) {
    case 'volume':
    case 'pan':
      return object({ kind: oneOf(kind) })(value, path);
    case 'param':
      return object({ kind: oneOf(kind), slot: string, param: string })(value, path);
    case 'controller':
      return object({ kind: oneOf(kind), controller: number })(value, path);
    default:
      return invalid(`${path}.kind`, 'one of volume, pan, param, controller');
  }
};

/** Validate the same skill controls for a trial run and a stored skill region. */
export const readControlValues = (input: unknown, path = 'values'): Record<string, ControlValue> =>
  dictionary(control)(input, path);

const skillFields = { values: readControlValues, material: list(string), seed: number };
const curves = dictionary(nullable(list(object({ at: normalized, value: number }))));

type OpName = Op['op'];
type OpReaders = { [K in OpName]: Reader<Omit<Extract<Op, { op: K }>, 'op'>> };

const operations = {
  setProject: object({}, { name: string, tempoBpm: number, meter, bars: number, loop }),
  addTrack: object({}, { name: string, index: number }),
  removeTrack: object(track),
  setTrack: object(track, {
    name: string,
    volumeDb: number,
    pan: number,
    mute: boolean,
    solo: boolean,
    index: number,
  }),
  setInstrument: object({ ...track, plugin: nullable(plugin) }),
  addEffect: object({ ...track, plugin }, { index: number }),
  removeEffect: object(slot),
  setPlugin: object(slot, { bypass: boolean, state: string, params: dictionary(number) }),
  addNoteRegion: object({ ...track, start: ticks, length: ticks }, { name: string, notes }),
  addAudioRegion: object(
    { ...track, start: ticks, audio: object({ file: string, durationSec: number }) },
    { length: ticks, offsetSec: number, gainDb: number, name: string },
  ),
  removeRegion: object(region),
  setRegion: object(region, {
    start: ticks,
    length: ticks,
    name: string,
    mute: boolean,
    track: string,
    gainDb: number,
    offsetSec: number,
  }),
  addNotes: object({ ...region, notes }),
  setNotes: object({ ...region, notes: patches }),
  removeNotes: object({ ...region, notes: list(string) }),
  replaceNotes: object({ ...region, notes }, { controllers }),
  setControllers: object({ ...region, controllers }),
  setLine: object({ ...track, target, points }),
  placeSkill: object(
    { ...track, start: ticks, length: ticks, skill: string },
    { ...skillFields, name: string },
  ),
  setSkill: object(region, { ...skillFields, curves, skill: string }),
  detachSkill: object(region),
  relinkSkill: object(region),
} satisfies OpReaders;

function audioSeconds(quarters: number, tempoBpm: number, path: string): number {
  if (!Number.isFinite(tempoBpm) || tempoBpm <= 0) return invalid('Tempo', 'positive and finite');
  // An audio file can start between ticks. Scale by one quarter's duration without rounding.
  const seconds = quarters * ticksToSeconds(PPQ, tempoBpm);
  return Number.isFinite(seconds) ? seconds : invalid(path, 'a representable duration in quarters');
}

/** Throws one actionable sentence on a malformed intent, before anything reaches the store. */
export function convertOp(input: unknown, tempoBpm: number): Op {
  const { op, ...fields } = record(input, 'Operation');
  if (typeof op !== 'string') return invalid('Operation.op', 'an operation name');
  if (!Object.hasOwn(operations, op)) throw new Error(`Unknown operation "${op}".`);
  // The lookup and the discriminant use the same name, validated by OpReaders above.
  const intent = { op, ...operations[op as OpName](fields, op) } as Op;
  if (intent.op === 'addAudioRegion') {
    intent.audio.durationSec = audioSeconds(
      intent.audio.durationSec,
      tempoBpm,
      'audio.durationSec',
    );
  }
  if (
    (intent.op === 'addAudioRegion' || intent.op === 'setRegion') &&
    intent.offsetSec !== undefined
  ) {
    intent.offsetSec = audioSeconds(intent.offsetSec, tempoBpm, 'offsetSec');
  }
  return intent;
}
