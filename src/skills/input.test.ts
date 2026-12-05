// Exercise the plain-data projection and the functions a rule receives at run time.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { PPQ } from '../core/schema.ts';
import { buildSkillInput, makeSkillInput } from './input.ts';
import { choice, curve, number, pitch, pitchSet, seed, steps, text, toggle, xy } from './kit.ts';

const controls = {
  density: number({ label: 'Density', default: 4, min: 0, max: 10, step: 1 }),
  pitch: pitch({ label: 'Pitch', default: 60 }),
  mode: choice({ label: 'Mode', default: 'off', options: ['on', 'off'] }),
  pad: xy({ label: 'Pad', default: [0, 0], axes: ['x', 'y'] }),
  accents: curve({ label: 'Accents', default: [1, 0] }),
  scale: pitchSet({ label: 'Scale', default: [0, 7] }),
  enabled: toggle({ label: 'Enabled', default: true }),
  words: text({ label: 'Words', default: 'hello' }),
  dice: seed({ label: 'Dice', default: 55 }),
  pattern: steps({
    label: 'Pattern',
    rows: ['A', 'B'],
    steps: 2,
    default: [
      [true, false],
      [false, true],
    ],
  }),
};

function fixture() {
  const project = structuredClone(demoProject);
  const region = project.tracks[1]!.regions[0]!;
  if (region.source.kind !== 'skill') throw new Error('Fixture must have a skill region');
  return { project, region, source: region.source };
}

describe('skill input', () => {
  it('keeps matching controls, fills defaults and returns independent plain data', () => {
    const { project, source } = fixture();
    source.values = {
      density: 0,
      pitch: 'bad',
      mode: 'removed',
      pad: [0],
      scale: [0, 12],
      accents: [0.2, 0.4],
      pattern: [[true, true]],
      enabled: false,
      words: '',
      stale: 42,
    };
    const data = buildSkillInput(project, 'r2', controls);
    expect(structuredClone(data).values).toEqual({
      density: 0,
      pitch: 60,
      mode: 'off',
      pad: [0, 0],
      scale: [0, 7],
      accents: [0.2, 0.4],
      pattern: [
        [true, false],
        [false, true],
      ],
      enabled: false,
      words: '',
      dice: 55,
    });
    expect(data.values.accents).not.toBe(source.values.accents);
    expect(data.values.pattern).not.toBe(controls.pattern.default);
    expect((data.values.pattern as boolean[][])[0]).not.toBe(controls.pattern.default[0]);
  });

  it('interpolates and bounds a normalized line while holding its endpoints', () => {
    const { project, source, region } = fixture();
    source.curves.density = [
      { at: 0.75, value: 15 },
      { at: 0.25, value: -5 },
    ];
    source.curves.pitch = [{ at: 0, value: 100 }];
    const data = buildSkillInput(project, region.id, controls);
    expect(Object.keys(data.curves)).toEqual(['density']);
    const input = makeSkillInput(data);
    expect(input.value('density', 0)).toBe(0);
    expect(input.value('density', region.length * 0.375)).toBe(0);
    expect(input.value('density', region.length / 2)).toBe(5);
    expect(input.value('density', region.length)).toBe(10);
    expect(source.curves.density[0]!.at).toBe(0.75);
    source.curves.density = [{ at: 0.5, value: 3 }];
    expect(makeSkillInput(buildSkillInput(project, region.id, controls)).value('density', 0)).toBe(
      3,
    );
    source.curves.density = [];
    expect(makeSkillInput(buildSkillInput(project, region.id, controls)).value('density', 99)).toBe(
      2,
    );
  });

  it('translates overlapping notes to the target clock and keeps material in its own time', () => {
    const { project, region, source } = fixture();
    region.start = PPQ * 1.5;
    region.length = PPQ * 1.5;
    project.meter = { numerator: 6, denominator: 8 };
    source.material = ['r1'];
    const data = buildSkillInput(project, region.id, controls);
    expect(data.context).toMatchObject({
      ppq: PPQ,
      tempoBpm: 100,
      beatTicks: PPQ / 2,
      barTicks: PPQ * 3,
      meter: project.meter,
      regionStart: region.start,
      track: { id: 't2', name: 'Pulse', instrument: null },
    });
    expect(data.context.surroundings).toHaveLength(1);
    const [nearby] = data.context.surroundings;
    expect(nearby).toMatchObject({ track: 't1', name: 'Keys' });
    expect(nearby!.notes.map((note) => [note.pitch, note.start, note.startOffset])).toEqual([
      [64, -PPQ / 2, 14],
      [67, PPQ / 2, -9],
    ]);
    expect(data.material).toHaveLength(1);
    expect(data.material[0]).toHaveLength(12);
    expect(data.material[0]![1]).toMatchObject({ start: PPQ, pitch: 64, lengthOffset: -60 });
    expect(data.material[0]![11]!.spelling).toBe('C4');
    expect(data.material[0]![0]).not.toHaveProperty('id');
  });

  it('includes only audible tracks and regions in surroundings and always keeps explicit material', () => {
    const { project, region, source } = fixture();
    const keys = project.tracks[0]!;
    const pulse = project.tracks[1]!;
    const phrase = keys.regions[0]!;
    source.material = [phrase.id];
    const nearby = () => buildSkillInput(project, region.id, controls).context.surroundings;

    pulse.solo = true;
    expect(nearby()).toEqual([]);
    keys.solo = true;
    expect(nearby()[0]?.notes).toHaveLength(12);
    keys.mute = true;
    expect(nearby()).toEqual([]);
    keys.mute = false;
    phrase.mute = true;
    const data = buildSkillInput(project, region.id, controls);
    expect(data.context.surroundings).toEqual([]);
    expect(data.material[0]).toHaveLength(12);
  });

  it('uses sounding intervals for overlap and preserves written times and offsets', () => {
    const { project, region } = fixture();
    region.start = PPQ;
    region.length = 60;
    const keys = project.tracks[0]!;
    const phrase = keys.regions[0]!;
    if (phrase.kind !== 'notes') throw new Error('Expected a note region');
    const note = { ...phrase.notes[0]!, lengthOffset: 0 };
    phrase.notes = [
      { ...note, startOffset: 30 },
      { ...note, id: 'n2', lengthOffset: 1 },
      { ...note, id: 'n3' }, // Ends exactly at the start of the target.
      { ...note, id: 'n4', start: PPQ - 2, length: 10, lengthOffset: -8 },
    ];
    keys.regions.push({
      ...phrase,
      id: 'r3',
      start: region.start + region.length,
      notes: [
        { ...note, id: 'n5', startOffset: -1 },
        { ...note, id: 'n6' }, // Starts exactly at the end of the target.
      ],
    });
    const { surroundings } = buildSkillInput(project, region.id, controls).context;
    expect(surroundings[0]!.notes).toMatchObject([
      { start: -PPQ, length: PPQ, startOffset: 30, lengthOffset: 0 },
      { start: -PPQ, length: PPQ, startOffset: 0, lengthOffset: 1 },
      { start: 60, length: PPQ, startOffset: -1, lengthOffset: 0 },
    ]);
  });

  it('starts an independent deterministic sequence for every run, including seed zero', () => {
    const { project } = fixture();
    const data = buildSkillInput(project, 'r2', controls);
    const draws = (seed: number) => {
      const input = makeSkillInput({ ...data, seed });
      return Array.from({ length: 12 }, () => input.random());
    };
    const sequence = draws(0);
    expect(sequence).toEqual(draws(0));
    expect(sequence).not.toEqual(draws(1));
    expect(new Set(sequence).size).toBeGreaterThan(1);
    expect(sequence.every((value) => value >= 0 && value < 1)).toBe(true);
  });

  it('reports an unknown or non-skill region', () => {
    expect(() => buildSkillInput(demoProject, 'missing', controls)).toThrow('missing');
    expect(() => buildSkillInput(demoProject, 'r1', controls)).toThrow('r1');
  });
});
