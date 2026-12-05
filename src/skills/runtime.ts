// Loads library builds and runs each compiled musical rule in its own module worker.
// Browser-host examples use the same input and output rules in the page.
import type { BuiltSkill } from '../host/api.ts';
import type { SkillInputData } from './input.ts';
import type { Skill, SkillOutput } from './kit.ts';
import {
  describeSkill,
  readSkill,
  runSkill,
  type SkillDescription,
  type WorkerReply,
  type WorkerRequest,
} from './worker.ts';

export interface SkillRuntime {
  /** Registers a new build, including a failed build. An empty build removes the skill. */
  setSkill(built: BuiltSkill): Promise<void>;
  /** Rejects with the load or build error when the skill is unavailable. */
  describe(name: string): Promise<SkillDescription>;
  run(name: string, data: SkillInputData): Promise<SkillOutput>;
}

interface LoadedSkill {
  describe(): Promise<SkillDescription>;
  run(data: SkillInputData): Promise<SkillOutput>;
  dispose(): void;
}

function pageSkill(built: BuiltSkill): LoadedSkill {
  const lifetime = new AbortController();
  const skill = Promise.resolve().then(async () => {
    lifetime.signal.throwIfAborted();
    if (!built.load) throw new Error(built.error ?? 'Missing skill module.');
    return readSkill(await built.load());
  });
  const disposed = new Promise<never>((_, reject) => {
    lifetime.signal.onabort = () => reject(lifetime.signal.reason);
  });
  const ready = Promise.race([skill, disposed]);

  function withSkill<T>(use: (loaded: Skill) => T) {
    return ready.then((loaded) => {
      // Disposal can also happen after loading, before this operation gets its turn.
      lifetime.signal.throwIfAborted();
      return use(loaded);
    });
  }

  return {
    describe: () => withSkill(describeSkill),
    run: (data) => withSkill((loaded) => runSkill(loaded, structuredClone(data))),
    dispose: () => lifetime.abort(new Error('The skill build was replaced or removed.')),
  };
}

const RUN_TIMEOUT_MS = 300;
// Startup also covers fetching the worker entry and evaluating the skill's module.
const LOAD_TIMEOUT_MS = 5000;

function workerSkill(code: string): LoadedSkill {
  let worker: Worker | undefined;
  let nextId = 0;
  let stopped = new Error('Skill worker is unavailable.');
  const pending = new Map<
    number,
    {
      resolve(reply: WorkerReply): void;
      reject(reason: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  function stop(reason: Error) {
    worker?.terminate();
    worker = undefined;
    stopped = reason;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(reason);
    }
    pending.clear();
  }

  function send(message: WorkerRequest): Promise<WorkerReply> {
    const target = worker;
    if (!target) return Promise.reject(stopped);
    const timeout = message.kind === 'run' ? RUN_TIMEOUT_MS : LOAD_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        stop(new Error(`Skill ${message.kind} timed out after ${timeout} ms.`));
        if (message.kind === 'run') {
          // Re-import the last build. A broken import fails once, without a restart loop.
          ready = start();
          void ready.catch(() => {});
        }
      }, timeout);
      pending.set(message.id, { resolve, reject, timer });
      try {
        target.postMessage(message);
      } catch (error) {
        clearTimeout(timer);
        pending.delete(message.id);
        reject(error);
      }
    });
  }

  async function start(): Promise<SkillDescription> {
    const target = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker = target;
    target.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (worker !== target) return;
      const request = pending.get(data?.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(data.id);
      if (data.kind === 'error') request.reject(new Error(data.error));
      else request.resolve(data);
    };
    target.onerror = (event) => {
      if (worker === target) stop(new Error(event.message || 'Skill worker failed.'));
    };
    target.onmessageerror = () => {
      if (worker === target) stop(new Error('Could not read the skill worker reply.'));
    };
    try {
      const reply = await send({ kind: 'load', id: ++nextId, code });
      if (reply.kind !== 'loaded') throw new Error('Expected the skill description.');
      return reply.description;
    } catch (error) {
      if (worker === target) stop(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  let ready = start();
  return {
    describe: () => ready,
    async run(data) {
      await ready;
      const reply = await send({ kind: 'run', id: ++nextId, data });
      if (reply.kind !== 'output') throw new Error('Expected the skill output.');
      return reply.output;
    },
    dispose: () => stop(new Error('The skill build was replaced or removed.')),
  };
}

export function createSkillRuntime(): SkillRuntime {
  const skills = new Map<string, LoadedSkill>();

  function get(name: string) {
    const skill = skills.get(name);
    if (!skill) throw new Error(`Unknown skill: ${name}.`);
    return skill;
  }

  return {
    async setSkill(built) {
      skills.get(built.name)?.dispose();
      skills.delete(built.name);
      if (built.code === undefined && !built.load && !built.error) return;
      const skill = built.code !== undefined ? workerSkill(built.code) : pageSkill(built);
      skills.set(built.name, skill);
      // Keep failed builds queryable with their original error until the host rebuilds them.
      await skill.describe().catch(() => {});
    },
    async describe(name) {
      return structuredClone(await get(name).describe());
    },
    async run(name, data) {
      return get(name).run(data);
    },
  };
}
