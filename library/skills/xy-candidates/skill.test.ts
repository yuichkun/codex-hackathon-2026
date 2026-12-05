// Check that the three candidates stay distinct, repeatable and bounded by the region.
import { expect, it } from 'vite-plus/test';
import type { SkillInput } from 'kit';
import skill from './skill.ts';

type Input = SkillInput<typeof skill.controls>;

function input(values: Partial<Input['values']> = {}, length = 1920): Input {
  return {
    values: { xy: [0.5, 0.5], variant: 'Anchor', ...values },
    range: { length },
    context: {
      ppq: 960,
      tempoBpm: 90,
      meter: { numerator: 6, denominator: 8 },
      beatTicks: 480,
      barTicks: 2880,
      regionStart: 0,
      track: { id: 't1', name: 'Keys', instrument: null },
      surroundings: [],
    },
    seed: 1,
    random: () => 0,
    material: [],
    samples: [],
    value() {
      throw new Error('This skill has no number controls.');
    },
  };
}

it('compares three distinct rhythms and pitch contours at the same position', () => {
  const notes = (variant: string) => skill.generate(input({ variant })).notes;
  expect(notes('Anchor')[0]!.start).toBe(0);
  expect(notes('Answer')[0]!.start).toBeGreaterThan(0);
  expect(
    notes('Climb')
      .slice(0, 4)
      .map((note) => note.pitch),
  ).toEqual([55, 59, 62, 67]);
  expect(notes('Climb')).not.toEqual(notes('Anchor'));
  expect(notes('Answer')).toEqual(notes('Answer'));
});

it('makes the figure denser to the right and an octave higher at the top', () => {
  const low = skill.generate(input({ xy: [0, 0] })).notes;
  const high = skill.generate(input({ xy: [1, 1] })).notes;
  expect(low).toHaveLength(4);
  expect(high).toHaveLength(16);
  expect(high[0]!.pitch - low[0]!.pitch).toBe(12);
});

it('takes the root from the supplied material and clips the last note to the range', () => {
  const data = input({ xy: [0, 0] }, 501);
  data.material = [[{ pitch: 62, start: 0, length: 100 }]];
  expect(
    skill.generate(data).notes.map(({ start, length, pitch }) => [start, length, pitch]),
  ).toEqual([
    [0, 480, 50],
    [480, 21, 50],
  ]);
  expect(skill.generate(input({ variant: 'Answer' }, 1)).notes).toEqual([]);
  expect(skill.generate(input({}, 0)).notes).toEqual([]);
});
