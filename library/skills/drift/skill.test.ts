// Check how the written grid and the played timing respond to the drift controls.
import { describe, expect, it } from 'vite-plus/test';
import type { SkillInput } from 'kit';
import drift from './skill.ts';

type Input = SkillInput<typeof drift.controls>;

function input(patch: Partial<Input['values']> = {}): Input {
  const { copies, interval, maxDrift, shape } = drift.controls;
  const values = {
    copies: copies.default,
    interval: interval.default,
    maxDrift: maxDrift.default,
    shape: shape.default,
    ...patch,
  };
  return {
    values,
    value: (name) => values[name],
    range: { length: 4 * 960 },
    material: [],
    samples: [],
    seed: 1,
    random: () => 0.5,
    context: {
      ppq: 960,
      tempoBpm: 120,
      meter: { numerator: 4, denominator: 4 },
      beatTicks: 960,
      barTicks: 3840,
      regionStart: 0,
      surroundings: [],
      track: { id: 't1', name: 'Keys', instrument: null },
    },
  };
}

describe('Drift', () => {
  it('repeats a default phrase deterministically and responds to the number of voices', () => {
    const base = input({ copies: 1 });
    base.range.length *= 2;
    const first = drift.generate(base);
    expect(drift.generate(base)).toEqual(first);
    expect(first.notes.map((note) => note.pitch)).toEqual([60, 63, 67, 65, 60, 63, 67, 65]);
    expect(drift.generate(input({ copies: 3 })).notes).toHaveLength(12);
  });

  it('uses played offsets for sub-grid delays and writes complete grid steps into the score', () => {
    const model = input({ copies: 2, interval: 12, maxDrift: 0.35, shape: [0, 1, 0] });
    model.range.length = 3 * 960;
    model.material = [
      [],
      [
        {
          pitch: 61,
          start: 0,
          length: 240,
          velocity: 91,
          spelling: 'Db4',
          startOffset: 10,
          lengthOffset: -20,
        },
      ],
    ];
    const notes = drift.generate(model).notes;
    expect(notes.map(({ pitch }) => pitch)).toEqual([61, 73, 61, 73, 61, 73]);
    expect(notes.map(({ start, startOffset }) => [start, startOffset])).toEqual([
      [0, 10],
      [0, 10],
      [960, 10],
      [1200, 106],
      [1920, 10],
      [1920, 10],
    ]);
    expect(notes[0]).toMatchObject({ spelling: 'Db4', velocity: 91, lengthOffset: -20 });
    expect(notes[1]).not.toHaveProperty('spelling');
    model.values.maxDrift = 0.1;
    expect(drift.generate(model).notes[3]).toMatchObject({ start: 960, startOffset: 106 });
    model.values.shape = [0, 0];
    expect(drift.generate(model).notes[3]).toMatchObject({ start: 960, startOffset: 10 });
  });

  it('samples numeric automation at each attack', () => {
    const model = input({ copies: 2, shape: [1], maxDrift: 0 });
    model.value = (name, at) => (name === 'maxDrift' && at >= 960 ? 0.5 : model.values[name]);
    const { notes } = drift.generate(model);
    expect(notes[1]?.start).toBe(0);
    expect(notes[3]?.start).toBe(1440);
  });

  it.each([
    { length: 100, audible: [] },
    { length: 240, audible: [[0, 40]] },
  ])('clips a $length-tick note starting 200 ticks early', ({ length, audible }) => {
    const model = input({ copies: 1, maxDrift: 0 });
    model.range.length = 960;
    model.material = [[{ pitch: 60, start: 0, startOffset: -200, length }]];

    const { notes } = drift.generate(model);
    expect(
      notes.map((note) => [
        note.start + (note.startOffset ?? 0),
        note.length + (note.lengthOffset ?? 0),
      ]),
    ).toEqual(audible);
  });

  it('keeps a delayed voice on the last grid line when its played tail overlaps the region', () => {
    const model = input({ copies: 2, interval: 7, maxDrift: 0.5, shape: [1] });
    model.range.length = 900;
    model.material = [[{ pitch: 60, start: 480, length: 240, startOffset: -120 }]];

    expect(drift.generate(model).notes).toMatchObject([
      { pitch: 60, start: 480, length: 240, startOffset: -120, lengthOffset: 0 },
      { pitch: 67, start: 720, length: 180, startOffset: 120, lengthOffset: -120 },
    ]);

    model.range.length = 840;
    expect(drift.generate(model).notes.map((note) => note.pitch)).toEqual([60]);
  });

  it('keeps written and played notes in a partial region and omits out-of-register copies', () => {
    const model = input({ copies: 3, interval: 12, maxDrift: 0.15, shape: [1] });
    model.range.length = 1761;
    model.context = {
      ...model.context,
      beatTicks: 480,
      barTicks: 2880,
      meter: { numerator: 6, denominator: 8 },
    };
    model.material = [
      [{ pitch: 110, start: 91, length: 450, startOffset: -100, lengthOffset: 500 }],
    ];
    const { notes } = drift.generate(model);
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) {
      const played = note.start + (note.startOffset ?? 0);
      const duration = note.length + (note.lengthOffset ?? 0);
      expect(note.pitch).toBeLessThanOrEqual(127);
      expect(note.start % 120).toBe(0);
      expect(note.start).toBeGreaterThanOrEqual(0);
      expect(note.length).toBeGreaterThan(0);
      expect(note.start + note.length).toBeLessThanOrEqual(model.range.length);
      expect(played).toBeGreaterThanOrEqual(0);
      expect(duration).toBeGreaterThan(0);
      expect(played + duration).toBeLessThanOrEqual(model.range.length);
    }
  });
});
