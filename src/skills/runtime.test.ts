// Exercises the public runtime as the browser and desktop hosts use it.
// The worker double withholds one reply so the deadline can be checked without wall-clock delays.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { SkillInputData } from './input.ts';
import { defineSkill, number, type Skill } from './kit.ts';
import { createSkillRuntime } from './runtime.ts';
import type { WorkerReply, WorkerRequest } from './worker.ts';

const data: SkillInputData = {
  values: { pitch: 65 },
  curves: {},
  range: { length: 960 },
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
  seed: 7,
};
const pulse = defineSkill({
  title: 'Pulse',
  description: 'Play the chosen pitch.',
  controls: { pitch: number({ label: 'Pitch', default: 60, min: 0, max: 127, step: 1 }) },
  generate(input) {
    return {
      notes: [
        { pitch: input.value('pitch', 0), start: 0, length: 240 },
        { pitch: 60, start: input.range.length, length: 240 },
      ],
      note: 'One pulse',
    };
  },
});
const build = { name: 'pulse', builtAt: 1 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('skill runtime', () => {
  it('loads a page skill, exposes its description and filters its generated notes', async () => {
    const runtime = createSkillRuntime();
    await runtime.setSkill({ ...build, load: async () => pulse });

    expect(await runtime.describe('pulse')).toEqual({
      title: pulse.title,
      description: pulse.description,
      controls: pulse.controls,
    });
    const output = await runtime.run('pulse', data);
    expect(output.notes).toEqual([{ pitch: 65, start: 0, length: 240 }]);
    expect(output.note).toContain('One pulse');
    expect(output.note).toContain('1');
  });

  it.each(['remove', 'replace'])(
    'rejects pending page operations when a build changes (%s)',
    async (change) => {
      const runtime = createSkillRuntime();
      const generate = vi.fn(pulse.generate);
      let finish!: (value: typeof pulse) => void;
      const loading = new Promise<typeof pulse>((resolve) => {
        finish = resolve;
      });
      const first = runtime.setSkill({ ...build, load: () => loading });
      const run = expect(runtime.run('pulse', data)).rejects.toThrow('replaced or removed');
      const description = expect(runtime.describe('pulse')).rejects.toThrow('replaced or removed');
      await Promise.resolve();

      const next = { ...build, builtAt: 2 };
      await runtime.setSkill(
        change === 'remove'
          ? next
          : { ...next, load: async () => ({ ...pulse, title: 'New pulse' }) },
      );
      await Promise.all([run, description, first]);
      finish({ ...pulse, generate });

      if (change === 'remove') {
        await expect(runtime.run('pulse', data)).rejects.toThrow('Unknown skill');
        await expect(runtime.describe('pulse')).rejects.toThrow('Unknown skill');
      } else {
        expect((await runtime.describe('pulse')).title).toBe('New pulse');
        expect((await runtime.run('pulse', data)).notes).toHaveLength(1);
      }
      expect(generate).not.toHaveBeenCalled();
    },
  );

  it('keeps build and module-loading errors available to describe and run', async () => {
    const runtime = createSkillRuntime();
    await runtime.setSkill({ ...build, load: async () => pulse });
    await runtime.setSkill({ ...build, builtAt: 2, error: 'Bad syntax' });
    await expect(runtime.describe('pulse')).rejects.toThrow('Bad syntax');
    await expect(runtime.run('pulse', data)).rejects.toThrow('Bad syntax');

    await runtime.setSkill({
      ...build,
      builtAt: 3,
      load: async () => {
        throw new Error('Missing module');
      },
    });
    await expect(runtime.describe('pulse')).rejects.toThrow('Missing module');
    await expect(runtime.run('pulse', data)).rejects.toThrow('Missing module');
  });

  it('rejects a rule exception and keeps other skills available', async () => {
    const runtime = createSkillRuntime();
    await runtime.setSkill({ ...build, load: async () => pulse });
    await runtime.setSkill({
      name: 'broken',
      builtAt: 1,
      load: async () => ({
        ...pulse,
        generate() {
          throw new Error('Invalid rhythm');
        },
      }),
    });

    await expect(runtime.run('broken', data)).rejects.toThrow('Invalid rhythm');
    expect((await runtime.run('pulse', data)).notes).toHaveLength(1);
  });

  it('terminates an unresponsive worker at 300 ms and reloads the skill in a fresh worker', async () => {
    vi.useFakeTimers();
    const workers: TestWorker[] = [];
    const description: Pick<Skill, 'title' | 'description' | 'controls'> = {
      title: pulse.title,
      description: pulse.description,
      controls: pulse.controls,
    };
    class TestWorker {
      onmessage: ((event: MessageEvent<WorkerReply>) => void) | null = null;
      terminate = vi.fn();
      requests: WorkerRequest[] = [];
      constructor() {
        workers.push(this);
      }
      postMessage(request: WorkerRequest) {
        this.requests.push(request);
        let reply: WorkerReply;
        if (request.kind === 'load') {
          reply = { id: request.id, kind: 'loaded', description };
        } else if (workers[0] === this) {
          return;
        } else {
          reply = { id: request.id, kind: 'output', output: { notes: [], note: 'Recovered' } };
        }
        void Promise.resolve().then(() => {
          this.onmessage?.(new MessageEvent('message', { data: reply }));
        });
      }
    }
    vi.stubGlobal('Worker', TestWorker);
    const runtime = createSkillRuntime();
    const code = `export default { title: 'Rest', description: 'A bar of silence', controls: {},
      generate() { return { notes: [] }; } };`;
    await runtime.setSkill({ ...build, code });
    const first = workers[0]!;
    const rejection = expect(runtime.run('pulse', data)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(299);
    expect(first.requests.map((request) => request.kind)).toEqual(['load', 'run']);
    expect(first.terminate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    expect(first.terminate).toHaveBeenCalledOnce();
    await expect(runtime.run('pulse', data)).resolves.toEqual({ notes: [], note: 'Recovered' });
    expect(workers).toHaveLength(2);
    expect(workers[1]!.requests[0]).toMatchObject({ kind: 'load', code });
  });
});
