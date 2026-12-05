// A skill can be rewritten while regions still carry its previous declaration's values.
// Choose a display value without changing the saved region or coercing musical data.
import type { ControlValue } from '../../core/schema.ts';
import type { Control } from '../kit.ts';

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function accepts(control: Control, value: ControlValue): boolean {
  switch (control.kind) {
    case 'number':
      return inRange(value, control.min, control.max);
    case 'choice':
      return typeof value === 'string' && control.options.includes(value);
    case 'toggle':
      return typeof value === 'boolean';
    case 'pitch':
      return (
        inRange(value, Math.max(0, control.min ?? 0), Math.min(127, control.max ?? 127)) &&
        Number.isInteger(value)
      );
    case 'pitchSet':
      return (
        Array.isArray(value) &&
        value.every((pitch) => inRange(pitch, 0, 11) && Number.isInteger(pitch))
      );
    case 'xy':
      return (
        Array.isArray(value) && value.length === 2 && value.every((axis) => inRange(axis, 0, 1))
      );
    case 'curve':
      return Array.isArray(value) && value.every((height) => inRange(height, 0, 1));
    case 'steps':
      return (
        Array.isArray(value) &&
        value.length === control.rows.length &&
        value.every(
          (row) =>
            Array.isArray(row) &&
            row.length === control.steps &&
            row.every((step) => typeof step === 'boolean'),
        )
      );
    case 'seed':
      return Number.isSafeInteger(value);
    case 'text':
      return typeof value === 'string';
  }
}

export function controlValue(control: Control, saved: ControlValue | undefined): ControlValue {
  return saved !== undefined && accepts(control, saved) ? saved : control.default;
}
