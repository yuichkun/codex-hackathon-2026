// Load a built skill in its dedicated module Worker. The browser host uses the same
// description and generation functions for skills it imports directly in the page.
import { makeSkillInput, type SkillInputData } from './input.ts';
import type { Control, Skill, SkillNote, SkillOutput } from './kit.ts';

export type SkillDescription = Pick<Skill, 'title' | 'description' | 'controls'>;
export type WorkerRequest =
  | { kind: 'load'; id: number; code: string }
  | { kind: 'run'; id: number; data: SkillInputData };
export type WorkerReply =
  | { kind: 'loaded'; id: number; description: SkillDescription }
  | { kind: 'output'; id: number; output: SkillOutput }
  | { kind: 'error'; id: number; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isControl(value: unknown): value is Control {
  if (!isRecord(value) || typeof value.label !== 'string') return false;
  const initial = value.default;
  switch (value.kind) {
    case 'number':
      return [initial, value.min, value.max, value.step].every(Number.isFinite);
    case 'pitch':
      return Number.isInteger(initial);
    case 'seed':
      return Number.isFinite(initial);
    case 'choice':
      return (
        typeof initial === 'string' &&
        Array.isArray(value.options) &&
        value.options.every((option) => typeof option === 'string') &&
        value.options.includes(initial)
      );
    case 'toggle':
      return typeof initial === 'boolean';
    case 'curve':
    case 'pitchSet':
      return Array.isArray(initial) && initial.every(Number.isFinite);
    case 'xy':
      return (
        Array.isArray(initial) &&
        initial.length === 2 &&
        initial.every(Number.isFinite) &&
        Array.isArray(value.axes) &&
        value.axes.length === 2 &&
        value.axes.every((axis) => typeof axis === 'string')
      );
    case 'steps':
      return (
        Array.isArray(value.rows) &&
        value.rows.every((row) => typeof row === 'string') &&
        Array.isArray(initial) &&
        initial.length === value.rows.length &&
        Number.isInteger(value.steps) &&
        initial.every(
          (row) =>
            Array.isArray(row) &&
            row.length === value.steps &&
            row.every((step) => typeof step === 'boolean'),
        )
      );
    case 'text':
      return typeof initial === 'string';
    default:
      return false;
  }
}

export function readSkill(value: unknown): Skill {
  if (
    !isRecord(value) ||
    typeof value.title !== 'string' ||
    typeof value.description !== 'string' ||
    !isRecord(value.controls) ||
    typeof value.generate !== 'function'
  ) {
    throw new Error('Expected a skill with a title, description, controls and generate function.');
  }
  for (const [name, control] of Object.entries(value.controls)) {
    if (!isControl(control)) throw new Error(`Invalid declaration for control "${name}".`);
  }
  return value as unknown as Skill;
}

export function describeSkill({ title, description, controls }: Skill): SkillDescription {
  return { title, description, controls: structuredClone(controls) };
}

function validNote(note: SkillNote, regionLength: number): boolean {
  return (
    note != null &&
    Number.isInteger(note.start) &&
    note.start >= 0 &&
    note.start < regionLength &&
    Number.isInteger(note.length) &&
    note.length > 0 &&
    Number.isInteger(note.pitch) &&
    note.pitch >= 0 &&
    note.pitch <= 127 &&
    (note.velocity === undefined ||
      (Number.isInteger(note.velocity) && note.velocity >= 1 && note.velocity <= 127)) &&
    (note.startOffset === undefined || Number.isInteger(note.startOffset)) &&
    (note.lengthOffset === undefined || Number.isInteger(note.lengthOffset)) &&
    (note.spelling === undefined || typeof note.spelling === 'string')
  );
}

export function runSkill(skill: Skill, data: SkillInputData): SkillOutput {
  const regionLength = data.range.length;
  const output = skill.generate(makeSkillInput(data));
  if (!Array.isArray(output?.notes))
    throw new Error('Expected the skill to return an array of notes.');
  const notes = output.notes.filter((note) => validNote(note, regionLength));
  const dropped = output.notes.length - notes.length;
  if (!dropped) return output;
  const warning = `Dropped ${dropped} invalid note${dropped === 1 ? '' : 's'}.`;
  return { ...output, notes, note: output.note ? `${output.note} ${warning}` : warning };
}

async function loadCode(code: string): Promise<Skill> {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  try {
    const module = await import(/* @vite-ignore */ url);
    return readSkill(module.default);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Module workers expose importScripts even though calling it there is forbidden.
if (typeof importScripts === 'function' && typeof window === 'undefined') {
  let skill: Skill | undefined;
  const reply = (response: WorkerReply) => self.postMessage(response);
  self.addEventListener('message', async ({ data }: MessageEvent<WorkerRequest>) => {
    const { id } = data;
    try {
      if (data.kind === 'load') {
        skill = undefined;
        skill = await loadCode(data.code);
        reply({ kind: 'loaded', id, description: describeSkill(skill) });
      } else {
        if (!skill) throw new Error('No skill has been loaded.');
        reply({ kind: 'output', id, output: runSkill(skill, data.data) });
      }
    } catch (error) {
      reply({ kind: 'error', id, error: error instanceof Error ? error.message : String(error) });
    }
  });
}
