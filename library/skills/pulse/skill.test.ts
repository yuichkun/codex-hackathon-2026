// Exercise the sample with the pitch and density stored in the demo region.
import { describe, expect, it } from 'vite-plus/test';
import type { SkillInput } from 'kit';
import pulse from './skill.ts';

function input(): SkillInput<typeof pulse.controls> {
  return {
    values: { pitch: 48, density: 2, accent: pulse.controls.accent.default },
    value: () => 2,
    range: { length: 960 * 2 },
    context: {
      ppq: 960,
      tempoBpm: 100,
      meter: { numerator: 4, denominator: 4 },
      beatTicks: 960,
      barTicks: 3840,
      regionStart: 0,
      track: { id: 't2', name: 'Pulse', instrument: null },
      surroundings: [],
    },
    material: [],
    samples: [],
    seed: 1,
    random: () => 0.5,
  };
}

describe('pulse', () => {
  it('repeats the demo pitch on the subdivision grid with a beat accent', () => {
    const region = input();
    const result = pulse.generate(region);
    expect(pulse.generate(region)).toEqual(result);
    expect(result.notes.map(({ start }) => start)).toEqual([0, 480, 960, 1440]);
    expect(result.notes.every((note) => note.pitch === 48 && note.length === 480)).toBe(true);
    expect(result.notes.map(({ velocity }) => velocity)).toEqual([106, 72, 106, 72]);
  });

  it('samples the density line at beat boundaries and clips a partial last beat', () => {
    const region = input();
    region.context = {
      ...region.context,
      meter: { numerator: 6, denominator: 8 },
      beatTicks: 480,
      barTicks: 1440,
    };
    region.range.length = 850;
    region.value = (_, at) => (at === 0 ? 1 : 3);
    const { notes } = pulse.generate(region);
    expect(notes.map(({ start, length }) => [start, length])).toEqual([
      [0, 480],
      [480, 160],
      [640, 160],
      [800, 50],
    ]);
    expect(notes.every((note) => note.length + (note.lengthOffset ?? 0) > 0)).toBe(true);
  });

  it('changes the accent independently of the rhythm and transposes every stroke', () => {
    const region = input();
    region.values = { pitch: 63, density: 2, accent: 'Build' };
    const built = pulse.generate(region).notes;
    expect(built.every((note) => note.pitch === 63)).toBe(true);
    expect(built.map(({ velocity }) => velocity)).toEqual([64, 106, 64, 106]);
    region.values.accent = 'Even';
    const even = pulse.generate(region).notes;
    expect(even.map(({ start }) => start)).toEqual(built.map(({ start }) => start));
    expect(new Set(even.map(({ velocity }) => velocity)).size).toBe(1);
  });
});
