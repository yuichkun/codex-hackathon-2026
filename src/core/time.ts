// Time arithmetic everyone shares. Keep it here so no module invents its own.
import { PPQ, type Meter, type Ticks } from './schema.ts';

/** Ticks in one beat of the meter (a quarter note in x/4, an eighth in x/8). */
export const beatTicks = (meter: Meter): Ticks => (PPQ * 4) / meter.denominator;

/** Ticks in one bar. */
export const barTicks = (meter: Meter): Ticks => beatTicks(meter) * meter.numerator;

export const ticksToSeconds = (ticks: Ticks, tempoBpm: number): number =>
  (ticks / PPQ) * (60 / tempoBpm);

export const secondsToTicks = (seconds: number, tempoBpm: number): Ticks =>
  Math.round(seconds * (tempoBpm / 60) * PPQ);

/** Quarter notes (the unit the AI reads and writes, ai/tools.ts) to ticks. */
export const quartersToTicks = (quarters: number): Ticks => Math.round(quarters * PPQ);

export const ticksToQuarters = (ticks: Ticks): number => ticks / PPQ;

/** "3.2.120": bar, beat (both from 1) and ticks into the beat. For people; the AI uses quarters. */
export function formatPosition(ticks: Ticks, meter: Meter): string {
  const bar = barTicks(meter);
  const beat = beatTicks(meter);
  const inBar = ((ticks % bar) + bar) % bar;
  return `${Math.floor(ticks / bar) + 1}.${Math.floor(inBar / beat) + 1}.${inBar % beat}`;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 60 → "C4". Sharps only; a note's own `spelling` wins where there is one. */
export const pitchName = (pitch: number): string =>
  `${NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;

/** "C4", "F#3", "Bb2" → MIDI note number. Throws on anything else. */
export function parsePitch(name: string): number {
  const m = /^([A-Ga-g])([#b]*)(-?\d+)$/.exec(name.trim());
  if (!m) throw new Error(`Cannot read "${name}" as a pitch (e.g. C4, F#3, Bb2)`);
  const alter = [...m[2]!].reduce((sum, c) => sum + (c === '#' ? 1 : -1), 0);
  return STEPS[m[1]!.toUpperCase()]! + alter + (Number(m[3]) + 1) * 12;
}
