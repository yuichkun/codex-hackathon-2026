// Generated skill code can return malformed notes. Verify filtering at musical
// boundaries and that valid expressive timing, controllers and explanations survive.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { buildSkillInput } from './input.ts';
import { defineSkill, pitch, type Skill } from './kit.ts';
import { describeSkill, readSkill, runSkill } from './worker.ts';

const chord = defineSkill({
  title: 'Chord',
  description: 'A chord at the downbeat.',
  controls: { root: pitch({ label: 'Root', default: 60 }) },
  generate({ values }) {
    return { notes: [{ start: 0, length: 240, pitch: values.root }] };
  },
});

describe('skill module', () => {
  it('describes the controls without sharing mutable declarations', () => {
    const skill = readSkill(chord);
    const description = describeSkill(skill);
    expect(description).toEqual({
      title: chord.title,
      description: chord.description,
      controls: chord.controls,
    });
    description.controls.root!.label = 'Edited label';
    expect(chord.controls.root.label).toBe('Root');
  });

  it('reports invalid modules and control declarations before generation', () => {
    expect(() => readSkill(undefined)).toThrow();
    expect(() => readSkill({ ...chord, generate: null })).toThrow();
    expect(() =>
      readSkill({ ...chord, controls: { shape: { kind: 'xy', label: 'Shape' } } }),
    ).toThrow('shape');
  });
});

describe('generated notes', () => {
  const data = buildSkillInput(demoProject, 'r2', chord.controls);

  it('keeps the first and last legal starts, expressive timing and pedal events', () => {
    const first = { pitch: 0, start: 0, length: 1 };
    const last = {
      pitch: 127,
      start: data.range.length - 1,
      length: 50,
      velocity: 91,
      startOffset: -7,
      lengthOffset: 9,
      spelling: 'G9',
    };
    const controllers = [{ at: 0, controller: 64, value: 127 }];
    const skill: Skill = {
      ...chord,
      generate: () => ({
        notes: [
          first,
          last,
          { ...first, start: -1 },
          { ...first, start: data.range.length },
          { ...first, start: 0.5 },
          { ...first, length: 0 },
          { ...first, length: -1 },
          { ...first, length: 1.5 },
          { ...first, pitch: -1 },
          { ...first, pitch: 128 },
          { ...first, pitch: 60.5 },
        ],
        controllers,
        note: 'Opening chord.',
      }),
    };
    expect(runSkill(skill, data)).toEqual({
      notes: [first, last],
      controllers,
      note: 'Opening chord. Dropped 9 invalid notes.',
    });
  });

  it('counts malformed records and can add a note to a previously silent skill', () => {
    const skill = readSkill({ ...chord, generate: () => ({ notes: [null] }) });
    expect(runSkill(skill, data)).toEqual({ notes: [], note: 'Dropped 1 invalid note.' });
  });

  it('leaves valid output alone and rejects a missing note list', () => {
    expect(runSkill(readSkill(chord), data)).toEqual({
      notes: [{ start: 0, length: 240, pitch: 60 }],
    });
    expect(() => runSkill(readSkill({ ...chord, generate: () => ({}) }), data)).toThrow(
      'array of notes',
    );
  });
});
