// Saved region values may predate the current skill. Each editor needs its own value shape.
import { describe, expect, it } from 'vite-plus/test';
import type { ControlValue } from '../../core/schema.ts';
import type { Control } from '../kit.ts';
import { controlValue } from './controlValue.ts';

const cases: { control: Control; valid: ControlValue; incompatible: ControlValue[] }[] = [
  {
    control: { kind: 'number', label: 'Rate', min: 100, max: 101, step: 0.1, default: 100 },
    valid: 100.15,
    incompatible: [99, 101.1, '100.5', Infinity, NaN],
  },
  {
    control: { kind: 'choice', label: 'Direction', options: ['Up', 'Down'], default: 'Up' },
    valid: 'Down',
    incompatible: ['Removed option', false],
  },
  {
    control: { kind: 'toggle', label: 'Hold', default: true },
    valid: false,
    incompatible: ['false', 0],
  },
  {
    control: { kind: 'pitch', label: 'Root', min: 48, max: 72, default: 60 },
    valid: 72,
    incompatible: [47, 73, 60.5, 'C4'],
  },
  {
    control: { kind: 'pitchSet', label: 'Chord', default: [0, 4, 7] },
    valid: [],
    incompatible: [[12], [-1], [0.5], [[true]], 0],
  },
  {
    control: { kind: 'xy', label: 'Feel', axes: ['Swing', 'Accent'], default: [0, 0] },
    valid: [1, 0.5],
    incompatible: [[1], [0, 0, 0], [0, 2], [[true], [false]], 'old text'],
  },
  {
    control: { kind: 'curve', label: 'Dynamics', default: [0, 1] },
    valid: [0.1, 0.9, 0.5],
    incompatible: [1, 'old text', [NaN], [1.5], [[true]]],
  },
  {
    control: { kind: 'steps', label: 'Pulse', rows: ['Kick'], steps: 2, default: [[true, false]] },
    valid: [[false, true]],
    incompatible: [
      false,
      [1, 0],
      [[false]],
      [
        [true, true],
        [false, true],
      ],
    ],
  },
  {
    control: { kind: 'seed', label: 'Variation', default: 1 },
    valid: 0,
    incompatible: ['0', 0.2, Infinity],
  },
  {
    control: { kind: 'text', label: 'Phrase', default: 'dum' },
    valid: '',
    incompatible: [0, false, [1, 2]],
  },
];

describe('controlValue', () => {
  for (const { control, valid, incompatible } of cases) {
    it(`uses a compatible saved ${control.kind} value and falls back after a declaration change`, () => {
      expect(controlValue(control, valid)).toBe(valid);
      expect(controlValue(control, undefined)).toBe(control.default);
      for (const previous of incompatible) {
        expect(controlValue(control, previous)).toBe(control.default);
      }
    });
  }

  it('limits pitch to the MIDI range even without narrower bounds', () => {
    const pitch: Control = { kind: 'pitch', label: 'Root', default: 60 };
    expect(controlValue(pitch, 0)).toBe(0);
    expect(controlValue(pitch, 127)).toBe(127);
    expect(controlValue(pitch, 128)).toBe(60);
  });
});
