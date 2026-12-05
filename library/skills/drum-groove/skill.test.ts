// Check the audible rhythm, material preservation and boundaries using MIDI notes only.
import { expect, it } from 'vite-plus/test';
import type { SkillInput, SkillNote } from 'kit';
import skill from './skill.ts';

type Input = SkillInput<typeof skill.controls>;
const beat = 960;
const bar = 4 * beat;
const phrase = [36, 38, 36, 38].map((pitch, i) => ({
  pitch,
  start: i * beat,
  length: 120,
  velocity: [96, 112, 96, 107][i]!,
}));

function input(xy: [number, number], notes: SkillNote[] = phrase, length = bar): Input {
  return {
    values: { xy },
    range: { length },
    material: [notes],
    context: {
      ppq: beat,
      tempoBpm: 120,
      meter: { numerator: 4, denominator: 4 },
      beatTicks: beat,
      barTicks: bar,
      regionStart: 960,
      track: { id: 'kit', name: 'Drums', instrument: null },
      surroundings: [],
    },
    seed: 1,
    random: () => 0,
    value() {
      throw new Error('Expected XY control only');
    },
  };
}

it('plays four distinct grooves on the same four hits', () => {
  for (const [style, clock, counts] of [
    [0, 51, [9, 17]],
    [1, 42, [10, 27]],
  ] as const) {
    for (const density of [0, 1] as const) {
      const data = input([density, style]);
      const { notes } = skill.generate(data);
      expect(notes).toHaveLength(counts[density]);
      expect(notes.filter((n) => n.pitch === 38 && n.start % beat === 0)).toEqual([
        phrase[1],
        phrase[3],
      ]);
      expect(notes.find((n) => n.pitch === 36 && n.start === 0)?.velocity).toBe(style ? 112 : 66);
      expect(notes.filter((n) => n.pitch === clock).length).toBeGreaterThanOrEqual(4);
      expect(skill.generate(data).notes).toEqual(notes);
      const onsets = notes.map((n) => n.start + (n.startOffset ?? 0));
      if (style === 0) expect(onsets).toContain(1600);
      else expect(onsets.every((tick) => tick % 120 === 0)).toBe(true);
    }
  }
});

it('keeps all eight pad voices, flams, 32nds, and expressive gates verbatim at center', () => {
  const pitches = [36, 38, 39, 42, 45, 46, 50, 51];
  const material: SkillNote[] = pitches.flatMap((pitch, i) => [
    { pitch, start: i * 240, length: 100 + i, velocity: 64 + i, lengthOffset: -9 },
    { pitch, start: i * 240 + 120, length: 60, startOffset: -17, velocity: 105 - i },
  ]);
  material.push({ pitch: 38, start: 960, length: 45, startOffset: -41, velocity: 38 });
  const original = structuredClone(material);
  const data = input(skill.controls.xy.default, material);
  const result = skill.generate(data).notes;
  expect(result).toEqual(original);
  expect(result[0]).not.toBe(material[0]);
  expect(material).toEqual(original);
  expect(skill.generate(input([0.5, 0.5], [])).notes).toEqual([]);
  expect(skill.generate(input([1, 1], [])).notes).toHaveLength(27);
});

it('keeps later bars and other kit voices while revoicing written eighths', () => {
  const special = [
    { pitch: 45, start: 360, length: 540, velocity: 100 },
    { pitch: 50, start: 360, length: 800, velocity: 94 },
    { pitch: 46, start: 480, length: 100, velocity: 77 },
    { pitch: 39, start: 720, length: 130, velocity: 82 },
    { pitch: 42, start: 480, startOffset: 15, length: 120, velocity: 88 },
    { pitch: 42, start: bar + 480, length: 190, velocity: 96 },
  ];
  const straightHats = Array.from({ length: 8 }, (_, i) => ({
    pitch: 42,
    start: i * 480,
    length: 100,
    velocity: 96,
  }));
  const data = input([1, 0], [...special, ...straightHats], bar * 2);
  const original = structuredClone(data.material);
  const { notes } = skill.generate(data);
  expect(notes).toEqual(expect.arrayContaining(special));
  expect(notes).toContainEqual(straightHats[1]); // Main hit of the authored flam.
  expect(notes).not.toContainEqual(straightHats[3]);
  expect(notes.some((n) => n.pitch === 51 && n.start === 1440 && n.startOffset === 160)).toBe(true);
  expect(notes.filter((n) => n.start >= bar)).toEqual([special[5]]);
  expect(data.material).toEqual(original);
});

it('keeps a single written hat and keeps a pickup outside a regular quarter-note clock', () => {
  const pickup = { pitch: 42, start: beat / 2, length: 97, velocity: 96 };
  const quarters = Array.from({ length: 4 }, (_, i) => ({
    pitch: 42,
    start: i * beat,
    length: 110,
    velocity: 96,
  }));
  for (const xy of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ] as const) {
    expect(skill.generate(input([...xy], [pickup])).notes).toContainEqual(pickup);
  }
  const { notes } = skill.generate(input([1, 0], [...quarters, pickup]));
  expect(notes).toContainEqual(pickup);
  expect(notes.filter((n) => n.pitch === 42)).toHaveLength(1);
});

it('thins a saturated 32nd-note performance but carries the main hits and their flams', () => {
  const pitches = [36, 38, 39, 42, 45, 46, 50, 51];
  const roll: SkillNote[] = pitches.flatMap((pitch) =>
    Array.from({ length: 32 }, (_, i) => ({
      pitch,
      start: i * 120,
      length: 75,
      velocity: 82 + (i % 7),
    })),
  );
  const flam = { pitch: 38, start: beat, startOffset: -41, length: 45, velocity: 38 };
  const nextBar = { pitch: 50, start: bar, length: 480, velocity: 51 };
  const data = input([0.5, 0.5], [...roll, flam, nextBar], 2 * bar);
  const original = structuredClone(data.material);
  expect(skill.generate(data).notes).toEqual(data.material[0]);
  for (const style of [0, 1]) {
    data.values.xy = [0, style];
    const sparse = skill.generate(data).notes;
    data.values.xy = [1, style];
    const dense = skill.generate(data).notes;
    expect(sparse.length).toBeLessThan(32);
    expect(dense.length).toBeGreaterThan(216);
    for (const [pitch, start] of [
      [36, 0],
      [38, beat],
      [36, beat * 2],
      [38, beat * 3],
    ]) {
      expect(
        sparse.some((hit) => hit.pitch === pitch && hit.start === start && !hit.startOffset),
      ).toBe(true);
    }
    expect(sparse).toContainEqual(flam);
    expect(sparse.filter((hit) => hit.start >= bar)).toEqual([nextBar]);
    for (const pitch of [45, 50]) {
      const remaining = sparse.filter((hit) => hit.pitch === pitch && hit.start < bar);
      expect(remaining).toHaveLength(2);
      for (const hit of remaining) expect(roll).toContainEqual(hit);
    }
  }
  expect(data.material).toEqual(original);
});

it('fits crossing material to the new end while keeping its audible expression in all five positions', () => {
  const shortGate = {
    pitch: 45,
    start: 0,
    length: 2 * beat,
    velocity: 71,
    startOffset: 11,
    lengthOffset: -1700,
  };
  const earlyHit = { pitch: 50, start: 480, length: beat, velocity: 85, startOffset: -20 };
  const outside = { pitch: 46, start: beat, length: 120, velocity: 66 };
  const material = [shortGate, earlyHit, outside];
  const original = structuredClone(material);
  const positions: [number, number][] = [
    [0.5, 0.5],
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ];
  for (const xy of positions) {
    const { notes } = skill.generate(input(xy, material, beat));
    const kept = notes.find((n) => n.pitch === 45)!;
    expect(kept).toMatchObject({ start: 0, length: beat, velocity: 71, startOffset: 11 });
    expect(kept.length + kept.lengthOffset!).toBe(shortGate.length + shortGate.lengthOffset);
    expect(notes.find((n) => n.pitch === 50)).toEqual({
      ...earlyHit,
      length: 480,
      lengthOffset: 20,
    });
    expect(notes.some((n) => n.pitch === 46)).toBe(false);
    expect(notes.every((n) => n.start + n.length <= beat)).toBe(true);
  }
  expect(material).toEqual(original);
  expect(skill.generate(input([0.5, 0.5], material, bar)).notes).toEqual(original);
});

it('stays inside a partial bar at a different meter and stops on its boundary', () => {
  const data = input([1, 0], [], 1120);
  data.context.meter = { numerator: 3, denominator: 8 };
  data.context.beatTicks = 480;
  data.context.barTicks = 1440;
  data.context.tempoBpm = 73;
  const { notes } = skill.generate(data);
  expect(notes.some((n) => n.start === 480 && n.pitch === 38)).toBe(true);
  for (const note of notes) {
    const at = note.start + (note.startOffset ?? 0);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at + note.length).toBeLessThanOrEqual(1120);
  }
  data.range.length = 2880;
  expect(skill.generate(data).notes.every((n) => n.start < 1440)).toBe(true);
});
