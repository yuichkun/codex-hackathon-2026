// Check which precision-field edits produce a new XY position for the panel to commit.
import { describe, expect, it } from 'vite-plus/test';
import { readAxisEdit } from './XYControl.vue';

const original = [0.125, 0.5004] as const;

describe('XY axis input', () => {
  it.each([NaN, Infinity, -Infinity])('restores the field without committing %s', (raw) => {
    const input = { value: '', valueAsNumber: raw };
    expect(readAxisEdit(input, original, 1)).toBeUndefined();
    expect(input.value).toBe('0.5004');
  });

  it('keeps the stored value when the edit lands on the same normalized coordinate', () => {
    const input = { value: '0.5001', valueAsNumber: 0.5001 };
    expect(readAxisEdit(input, original, 1)).toBeUndefined();
    expect(input.value).toBe('0.5004');
  });

  it('commits a normalized change to the chosen axis only', () => {
    const input = { value: '0.2499', valueAsNumber: 0.2499 };
    expect(readAxisEdit(input, original, 0)).toEqual([0.25, 0.5004]);
    expect(input.value).toBe('0.25');
    expect(original).toEqual([0.125, 0.5004]);
  });
});
