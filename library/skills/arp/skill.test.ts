// Exercise the arpeggio rule with the same region-relative inputs it receives
// from the host, including seeded choices and a gate line that changes mid-phrase.
import { describe, expect, it } from 'vite-plus/test';
import type { SkillInput } from 'kit';
import arp from './skill.ts';

type Input = SkillInput<typeof arp.controls>;

function input(patch: Partial<Input['values']> = {}, length = 3840, seed = 7): Input {
  const controls = arp.controls;
  const values = {
    chord: controls.chord.default,
    low: controls.low.default,
    high: controls.high.default,
    direction: controls.direction.default,
    noteValue: controls.noteValue.default,
    gate: controls.gate.default,
    dynamics: controls.dynamics.default,
    ...patch,
  };
  let state = seed;
  return {
    values,
    value: (name) => values[name],
    range: { length },
    context: {
      ppq: 960,
      tempoBpm: 120,
      meter: { numerator: 4, denominator: 4 },
      beatTicks: 960,
      barTicks: 3840,
      regionStart: 0,
      track: { id: 't1', name: 'Keys', instrument: null },
      surroundings: [],
    },
    material: [],
    samples: [],
    seed,
    random() {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    },
  };
}

describe('Arpeggio', () => {
  it('spreads the chord across the register in the chosen order', () => {
    const pitches = (direction: string) =>
      arp.generate(input({ direction })).notes.map((note) => note.pitch);
    expect(pitches('Up')).toEqual([60, 64, 67, 72, 60, 64, 67, 72]);
    expect(pitches('Down')).toEqual([72, 67, 64, 60, 72, 67, 64, 60]);
    expect(pitches('Up and down')).toEqual([60, 64, 67, 72, 67, 64, 60, 64]);
    const singleTone = input({ direction: 'Up and down', chord: [2], low: 60, high: 62 });
    expect(arp.generate(singleTone).notes.map((note) => note.pitch)).toEqual(Array(8).fill(62));
  });

  it('uses the supplied sequence for random order and reproduces a seed', () => {
    const settings = { direction: 'Random' };
    const first = arp.generate(input(settings));
    expect(first).toEqual(arp.generate(input(settings)));
    expect(first).not.toEqual(arp.generate(input(settings, 3840, 42)));
    const forced = input(settings, 960);
    forced.random = () => 0.999;
    expect(arp.generate(forced).notes.map((note) => note.pitch)).toEqual([72, 72]);
  });

  it('keeps written triplets on the grid and clips the last note', () => {
    const region = input({ noteValue: 'Eighth triplet', dynamics: [0, 1] }, 641);
    region.value = (_name, at) => (at === 0 ? 25 : 100);
    const notes = arp.generate(region).notes;
    expect(notes.map(({ start, length }) => [start, length])).toEqual([
      [0, 320],
      [320, 320],
      [640, 1],
    ]);
    expect(notes.map((n) => n.length + (n.lengthOffset ?? 0))).toEqual([80, 320, 1]);
    expect(notes.map((n) => n.velocity)).toEqual([44, 78, 112]);
  });

  it('rests for an empty region, an empty chord, or a register with no chord tones', () => {
    expect(arp.generate(input({}, 0)).notes).toEqual([]);
    expect(arp.generate(input({ chord: [] })).notes).toEqual([]);
    expect(arp.generate(input({ low: 61, high: 63 })).notes).toEqual([]);
  });
});
