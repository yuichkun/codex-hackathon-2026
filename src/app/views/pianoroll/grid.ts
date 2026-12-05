// Convert grid gestures into region-local edits. Every update uses the notes as they
// were at pointer-down, so returning the pointer restores their original positions.
import type { NewNote, NotePatch } from '../../../core/ops.ts';
import type { Note } from '../../../core/schema.ts';

export function displaySpan(note: Note, mode: 'played' | 'written') {
  return mode === 'played'
    ? { start: note.start + note.startOffset, length: note.length + note.lengthOffset }
    : { start: note.start, length: note.length };
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

function snappedDelta(origin: number, ticks: number, step: number) {
  return ticks === 0 ? 0 : Math.round((origin + ticks) / step) * step - origin;
}

export function movePatches(
  notes: readonly Note[],
  anchor: Note,
  ticks: number,
  pitches: number,
  step: number,
  regionLength: number,
): NotePatch[] {
  let shift = snappedDelta(anchor.start, ticks, step);
  let transpose = Math.round(pitches);
  for (const note of notes) {
    shift = clamp(shift, -note.start, regionLength - note.start - note.length);
    transpose = clamp(transpose, -note.pitch, 127 - note.pitch);
  }
  return notes.map((note) => ({
    id: note.id,
    start: note.start + shift,
    pitch: note.pitch + transpose,
    ...(note.spelling !== undefined && { spelling: transpose === 0 ? note.spelling : null }),
  }));
}

export function resizePatches(
  notes: readonly Note[],
  anchor: Note,
  ticks: number,
  step: number,
  regionLength: number,
): NotePatch[] {
  let delta = snappedDelta(anchor.start + anchor.length, ticks, step);
  for (const note of notes) {
    const shortest = Math.max(1, 1 - note.lengthOffset);
    delta = clamp(delta, shortest - note.length, regionLength - note.start - note.length);
  }
  return notes.map((note) => ({ id: note.id, length: note.length + delta }));
}

export function newNote(
  pitch: number,
  fromTick: number,
  toTick: number,
  step: number,
  regionLength: number,
): NewNote {
  const cell = Math.floor(clamp(fromTick, 0, regionLength - 1) / step) * step;
  const target = clamp(Math.round(toTick / step) * step, 0, regionLength);
  const start = Math.min(cell, target);
  const end = target < cell ? cell : Math.min(regionLength, Math.max(cell + step, target));
  return { pitch: clamp(Math.round(pitch), 0, 127), start, length: end - start };
}
