// Exercise the host-to-store connection using real operations and a runtime whose runs
// finish only when the test chooses. This lets edits overtake earlier runs deterministically.
import { describe, expect, it, vi } from 'vite-plus/test';
import type { Op } from '../core/ops.ts';
import { PPQ } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import type { BuiltSkill, HostSkills } from '../host/api.ts';
import { attachSkills } from './attach.ts';
import type { SkillInputData } from './input.ts';
import { defineSkill, number, pitch, type SkillOutput } from './kit.ts';
import { createSkillRuntime, type SkillRuntime } from './runtime.ts';

const built = { name: 'pulse', builtAt: 1, code: 'first build' };
const description = {
  title: 'Pulse',
  description: 'Repeat a note.',
  controls: { density: number({ label: 'Density', min: 1, max: 8, step: 1, default: 2 }) },
};

// Let the queued promise continuations (including store listeners) finish.
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function output(pitch: number): SkillOutput {
  return {
    notes: [{ pitch, start: 0, length: PPQ }],
    controllers: [{ at: 0, controller: 64, value: 127 }],
    note: 'One pulse',
  };
}

async function setup() {
  const store = createStore();
  function edit(...ops: Op[]) {
    const result = store.commit({ author: { kind: 'human' }, ops });
    if (!result.ok) throw new Error(result.error.message);
  }
  edit({ op: 'addTrack' });
  const listeners = new Set<(skill: BuiltSkill) => void>();
  const host: HostSkills = {
    list: async () => [built],
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    libraryPath: async () => '',
  };
  const runs: {
    input: SkillInputData;
    resolve: (output: SkillOutput) => void;
    reject: (reason: Error) => void;
  }[] = [];
  const runtime = {
    setSkill: vi.fn(async (_skill: BuiltSkill) => {}),
    describe: async () => description,
    run: (_name, input) => new Promise((resolve, reject) => runs.push({ input, resolve, reject })),
  } satisfies SkillRuntime;
  const attachment = attachSkills(store, runtime, host);
  await attachment.ready;
  const place = () =>
    edit({ op: 'placeSkill', track: 't1', skill: 'pulse', start: 0, length: 4 * PPQ });
  const region = (index = 0) => {
    const item = store.project.tracks[0]!.regions[index];
    if (item?.kind !== 'notes') throw new Error('Expected a note region.');
    return item;
  };
  const rebuild = (build: BuiltSkill) => listeners.forEach((listener) => listener(build));
  return { store, edit, runs, runtime, attachment, place, region, rebuild };
}

describe('attached skills', () => {
  it('joins output to its edit and restores both sides on undo and redo without another run', async () => {
    const { store, edit, runs, runtime, attachment, place, region } = await setup();
    expect(runtime.setSkill).toHaveBeenCalledWith(built);
    expect(attachment.catalog.get('pulse')).toEqual(description);
    place();
    await settle();
    expect(runs[0]!.input.values.density).toBe(2);
    runs[0]!.resolve(output(60));
    await settle();
    const before = region();
    expect(before.notes[0]?.pitch).toBe(60);
    expect(before.controllers).toEqual(output(60).controllers);
    expect(attachment.regions.get('r1')?.note).toBe('One pulse');

    edit({ op: 'setSkill', region: 'r1', values: { density: 4 } });
    await settle();
    expect(runs[1]!.input.values.density).toBe(4);
    runs[1]!.resolve(output(72));
    await settle();
    const after = region();
    expect(after.notes[0]?.pitch).toBe(72);
    expect(store.history).toHaveLength(3); // Add track, place skill, change density.
    expect(store.undo()).toBe(true);
    await settle();
    expect(region()).toEqual(before);
    expect(store.redo()).toBe(true);
    await settle();
    expect(region()).toEqual(after);
    expect(runs).toHaveLength(2);
  });

  it('restores the second beat when a meter edit overtakes a skill pitch change', async () => {
    const store = createStore();
    const runtime = createSkillRuntime();
    const rule = defineSkill({
      title: 'Two beats',
      description: 'Play the selected pitch on the first two beats.',
      controls: { pitch: pitch({ label: 'Pitch', default: 60 }) },
      generate({ values, context: { beatTicks } }) {
        return {
          notes: [0, beatTicks].map((start) => ({ pitch: values.pitch, start, length: beatTicks })),
          controllers: [{ at: beatTicks, controller: 64, value: 127 }],
        };
      },
    });
    const attachment = attachSkills(store, runtime, {
      list: async () => [{ name: 'pulse', builtAt: 1, load: async () => rule }],
      onChange: () => () => {},
      libraryPath: async () => '',
    });
    const edit = (...ops: Op[]) =>
      expect(store.commit({ author: { kind: 'human' }, ops }).ok).toBe(true);
    const region = () => {
      const item = store.project.tracks[0]?.regions[0];
      if (item?.kind !== 'notes') throw new Error('Expected the skill region.');
      return item;
    };
    try {
      await attachment.ready;
      edit(
        { op: 'addTrack' },
        { op: 'placeSkill', track: 't1', skill: 'pulse', start: 0, length: 4 * PPQ },
      );
      await settle();
      const initial = region();
      expect(initial.notes[1]).toMatchObject({ pitch: 60, start: 960 });

      // Change the meter before the new pitch has finished generating in 4/4.
      edit({ op: 'setSkill', region: 'r1', values: { pitch: 67 } });
      edit({ op: 'setProject', meter: { numerator: 6, denominator: 8 } });
      await settle();
      const sixEight = region();
      const steps = store.history;
      expect(steps).toHaveLength(3);
      expect(sixEight.notes[1]).toMatchObject({ pitch: 67, start: 480 });
      expect(sixEight.controllers[0]?.at).toBe(480);

      expect(store.undo()).toBe(true);
      await settle();
      const fourFour = region();
      expect(store.project.meter).toEqual({ numerator: 4, denominator: 4 });
      expect(fourFour.source).toMatchObject({ values: { pitch: 67 } });
      expect(fourFour.notes[1]).toMatchObject({ pitch: 67, start: 960 });
      expect(fourFour.controllers[0]?.at).toBe(960);
      expect(store.history).toEqual(steps.slice(0, -1));

      expect(store.undo()).toBe(true);
      expect(region()).toEqual(initial);
      expect(store.redo()).toBe(true);
      expect(region()).toEqual(fourFour);
      expect(store.redo()).toBe(true);
      await settle();
      expect(store.project.meter).toEqual({ numerator: 6, denominator: 8 });
      expect(region()).toEqual(sixEight);
      expect(store.history).toEqual(steps);
    } finally {
      attachment.dispose();
    }
  });

  it('reruns an unfinished placement on redo after discarding its first result', async () => {
    const { store, runs, place, region } = await setup();
    place();
    await settle();
    expect(runs).toHaveLength(1);
    expect(store.undo()).toBe(true);
    runs[0]!.resolve(output(60));
    await settle();
    expect(store.project.tracks[0]!.regions).toHaveLength(0);

    expect(store.redo()).toBe(true);
    await settle();
    expect(region().notes).toEqual([]);
    expect(runs).toHaveLength(2);
    runs[1]!.resolve(output(72));
    await settle();
    expect(region().notes[0]?.pitch).toBe(72);
    expect(store.history).toHaveLength(2);
  });

  it('restores matching skill output when undo overtakes two material edits', async () => {
    const { store, edit, runs, region } = await setup();
    edit({
      op: 'addNoteRegion',
      track: 't1',
      start: 0,
      length: PPQ,
      notes: [{ pitch: 60, start: 0, length: PPQ }],
    });
    edit({
      op: 'placeSkill',
      track: 't1',
      skill: 'pulse',
      start: 0,
      length: PPQ,
      material: ['r1'],
    });
    await settle();
    runs[0]!.resolve(output(runs[0]!.input.material[0]![0]!.pitch));
    await settle();
    const originalNote = region(1).notes[0]!;
    expect(originalNote.pitch).toBe(60);

    for (const pitch of [62, 65]) {
      edit({ op: 'setNotes', region: 'r1', notes: [{ id: region().notes[0]!.id, pitch }] });
      await settle();
    }
    expect(runs.slice(1).map((run) => run.input.material[0]![0]!.pitch)).toEqual([62, 65]);
    expect(store.undo()).toBe(true);
    await settle();
    expect(region().notes[0]?.pitch).toBe(62);

    // Finish the newest run first so late results cannot hide a stale overwrite.
    for (const run of runs.slice(1).reverse()) {
      run.resolve(output(run.input.material[0]![0]!.pitch));
    }
    await settle();
    expect(region(1).notes[0]?.pitch).toBe(62);
    expect(store.undo()).toBe(true);
    await settle();
    expect(region(1).notes[0]).toEqual(originalNote);
  });

  it('uses changed material, curves and length and discards obsolete successes and errors', async () => {
    const { edit, runs, attachment, place, region } = await setup();
    place();
    edit({ op: 'addNoteRegion', track: 't1', start: 0, length: PPQ });
    edit({ op: 'setSkill', region: 'r1', material: ['r2'] });
    await settle();
    const first = runs.at(-1)!;
    expect(first.input.material).toEqual([[]]);

    edit({ op: 'addNotes', region: 'r2', notes: [{ pitch: 65, start: 0, length: PPQ }] });
    await settle();
    const second = runs.at(-1)!;
    expect(second.input.material[0]?.[0]?.pitch).toBe(65);

    const points = [
      { at: 0, value: 2 },
      { at: 1, value: 8 },
    ];
    edit({ op: 'setRegion', region: 'r1', length: 8 * PPQ });
    await settle();
    expect(runs.at(-1)!.input.range.length).toBe(8 * PPQ);
    edit({ op: 'setSkill', region: 'r1', curves: { density: points } });
    await settle();
    const latest = runs.at(-1)!;
    expect(latest.input.curves.density?.points).toEqual(points);
    latest.resolve(output(75));
    await settle();
    const stable = region();
    expect(stable.notes[0]?.pitch).toBe(75);
    first.reject(new Error('Obsolete error'));
    second.resolve(output(61));
    await settle();
    expect(region()).toEqual(stable);
    expect(attachment.regions.get('r1')?.error).toBeUndefined();
  });

  it('updates the copied pitch when an audible note on another track changes', async () => {
    const { store, edit, runs, place, region } = await setup();
    edit(
      { op: 'addTrack' },
      {
        op: 'addNoteRegion',
        track: 't2',
        start: 0,
        length: 8 * PPQ,
        notes: [
          { pitch: 60, start: 0, length: PPQ },
          { pitch: 72, start: 4 * PPQ, length: PPQ },
        ],
      },
    );
    place();
    await settle();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.input.material).toEqual([]);
    runs[0]!.resolve(output(runs[0]!.input.context.surroundings[0]!.notes[0]!.pitch));
    await settle();
    const original = region().notes;
    expect(original[0]?.pitch).toBe(60);

    // The second note starts at the exclusive end of the skill's range.
    edit({ op: 'setNotes', region: 'r1', notes: [{ id: 'n2', pitch: 74 }] });
    await settle();
    expect(runs).toHaveLength(1);

    edit({ op: 'setNotes', region: 'r1', notes: [{ id: 'n1', pitch: 63 }] });
    await settle();
    expect(runs).toHaveLength(2);
    runs[1]!.resolve(output(runs[1]!.input.context.surroundings[0]!.notes[0]!.pitch));
    await settle();
    const updated = region().notes;
    expect(updated[0]?.pitch).toBe(63);
    expect(store.undo()).toBe(true);
    await settle();
    expect(region().notes).toEqual(original);
    expect(runs).toHaveLength(2);
    expect(store.redo()).toBe(true);
    await settle();
    expect(region().notes).toEqual(updated);
    expect(runs).toHaveLength(2);
  });

  it('settles mutually audible skills and lets a later edit start a new run', async () => {
    const { edit, runs, place } = await setup();
    edit({ op: 'addTrack' });
    place();
    await settle();
    runs[0]!.resolve(output(60));
    await settle();
    let completed = 1;
    async function finishRuns() {
      const limit = completed + 8;
      while (completed < runs.length) {
        expect(completed, 'Two skills must stop triggering each other').toBeLessThan(limit);
        const run = runs[completed++]!;
        const other = run.input.context.surroundings[0]!.notes[0]!;
        run.resolve(output(other.pitch + 1));
        await settle();
      }
    }

    edit({ op: 'placeSkill', track: 't2', skill: 'pulse', start: 0, length: 4 * PPQ });
    await settle();
    expect(runs[1]!.input.context.surroundings[0]?.notes[0]?.pitch).toBe(60);
    await finishRuns();
    expect(runs[2]?.input.context.surroundings).toMatchObject([
      { track: 't2', notes: [{ pitch: 61 }] },
    ]);

    const settled = completed;
    edit({ op: 'setSkill', region: 'r1', seed: 12 });
    await settle();
    expect(runs.length).toBeGreaterThan(settled);
    expect(runs[settled]!.input.context.surroundings[0]?.track).toBe('t2');
    await finishRuns();
  });

  it('keeps a newer edit when a neighboring skill finishes an older chain', async () => {
    const { edit, runs, place } = await setup();
    edit({ op: 'addTrack' });
    place();
    runs[0]!.resolve(output(60));
    await settle();
    edit({ op: 'placeSkill', track: 't2', skill: 'pulse', start: 0, length: 4 * PPQ });
    runs[1]!.resolve(output(61));
    await settle();

    // The first skill is still responding to the second when the second's seed changes.
    edit({ op: 'setSkill', region: 'r2', seed: 12 });
    expect(runs).toHaveLength(4);
    runs[2]!.resolve(output(62));
    await settle();
    expect(runs).toHaveLength(5);
    expect(runs[4]!.input).toMatchObject({
      seed: 12,
      context: { surroundings: [{ track: 't1', notes: [{ pitch: 62 }] }] },
    });
  });

  it('keeps a generation error on its region, then recovers after a host rebuild', async () => {
    const { edit, attachment, runs, place, region, runtime, rebuild } = await setup();
    place();
    await settle();
    runs[0]!.resolve(output(66));
    await settle();
    edit({ op: 'setSkill', region: 'r1', seed: 12 });
    await settle();
    runs[1]!.reject(new Error('Rule failed'));
    await settle();
    expect(attachment.regions.get('r1')?.error).toContain('Rule failed');
    expect(region().notes[0]?.pitch).toBe(66);
    const nextBuild = { ...built, code: 'new rule', builtAt: 2 };
    rebuild(nextBuild);
    await settle();
    expect(runtime.setSkill).toHaveBeenCalledWith(nextBuild);
    runs[2]!.resolve(output(68));
    await settle();
    expect(region().notes[0]?.pitch).toBe(68);
    expect(attachment.regions.get('r1')?.error).toBeUndefined();
  });

  it('restores the error for a failed seed on undo and the successful notes on redo', async () => {
    const { store, edit, runtime, attachment, region } = await setup();
    vi.spyOn(runtime, 'run').mockImplementation(async (_name, input) => {
      if (input.seed === 5) throw new Error('Seed 5 failed');
      return output(72);
    });
    edit({ op: 'placeSkill', track: 't1', skill: 'pulse', start: 0, length: 4 * PPQ, seed: 5 });
    await settle();
    expect(attachment.regions.get('r1')?.error).toBe('Seed 5 failed');

    edit({ op: 'setSkill', region: 'r1', seed: 6 });
    await settle();
    expect(attachment.regions.get('r1')?.error).toBeUndefined();
    const notes = region().notes;
    expect(notes).toHaveLength(1);
    expect(notes[0]?.pitch).toBe(72);

    expect(store.undo()).toBe(true);
    await settle();
    expect(region().source).toMatchObject({ kind: 'skill', seed: 5 });
    expect(attachment.regions.get('r1')?.error).toBe('Seed 5 failed');
    expect(store.redo()).toBe(true);
    await settle();
    expect(region().source).toMatchObject({ kind: 'skill', seed: 6 });
    expect(attachment.regions.get('r1')?.error).toBeUndefined();
    expect(region().notes).toEqual(notes);
  });

  it('keeps failures for different tempos separate when the skill source is unchanged', async () => {
    const { store, edit, runs, attachment, place } = await setup();
    place();
    runs[0]!.reject(new Error('First tempo failed'));
    await settle();
    edit({ op: 'setProject', tempoBpm: store.project.tempoBpm + 10 });
    runs[1]!.reject(new Error('Second tempo failed'));
    await settle();

    expect(store.undo()).toBe(true);
    expect(attachment.regions.get('r1')?.error).toBe('First tempo failed');
    expect(store.redo()).toBe(true);
    expect(attachment.regions.get('r1')?.error).toBe('Second tempo failed');
    expect(runs).toHaveLength(2);
  });

  it('ignores a pending result and future edits and rebuilds after disposal', async () => {
    const { edit, attachment, runs, place, region, runtime, rebuild } = await setup();
    place();
    await settle();
    attachment.dispose();
    const registrations = runtime.setSkill.mock.calls.length;
    runs[0]!.resolve(output(67));
    edit({ op: 'setSkill', region: 'r1', seed: 2 });
    rebuild({ ...built, builtAt: 2 });
    await settle();
    expect(region().notes).toEqual([]);
    expect(runs).toHaveLength(1);
    expect(runtime.setSkill).toHaveBeenCalledTimes(registrations);
  });
});
