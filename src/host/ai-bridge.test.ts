// Exercise the Electron client and Node bridge together, with a real local stdio child.
// The fake server drives the same turn, approval and dynamic-tool messages as app-server.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { TOOLS } from '../ai/tools.ts';
import { register } from './ai-bridge.ts';
import { CHANNELS, type AiEvent, type HostBridge } from './api.ts';
import type { HostContext } from './context.ts';
import { createElectronHost } from './electron-client.ts';

const fakeServer = fileURLToPath(new URL('./ai/fake-app-server.mjs', import.meta.url));
const instructions = 'Help the musician arrange the current piece.';
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function setup(...serverArgs: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'music-ai-bridge-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  const library = join(root, 'library');
  await mkdir(join(repo, 'src/ai'), { recursive: true });
  await writeFile(join(repo, 'src/ai/instructions.md'), instructions);
  await mkdir(library);

  type Handler = (...args: unknown[]) => unknown;
  const handlers = new Map<string, Handler>();
  const main = Object.assign(new EventEmitter(), {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  });
  const page = new EventEmitter();
  const contents = {
    isDestroyed: () => false,
    mainFrame: {},
    send: (channel: string, payload: unknown) => page.emit(channel, payload),
  };
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  const context = {
    ipcMain: main as unknown as HostContext['ipcMain'],
    window: () =>
      ({ webContents: contents, isDestroyed: () => false }) as unknown as NonNullable<
        ReturnType<HostContext['window']>
      >,
    paths: { repo, library },
  };
  const client: HostBridge = {
    async invoke(channel, ...args) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error('No handler for ' + channel);
      return handler(sender, ...args);
    },
    send: (channel, ...args) => {
      main.emit(channel, sender, ...args);
    },
    on(channel, listen) {
      page.on(channel, listen);
      return () => {
        page.off(channel, listen);
      };
    },
  };
  const launch = vi.fn((cwd: string) =>
    spawn(process.execPath, [fakeServer, ...serverArgs], {
      cwd,
      stdio: 'pipe',
      env: {},
    }),
  );
  cleanup.push(register(context, launch));
  const ai = createElectronHost(client).ai!;
  const events: AiEvent[] = [];
  ai.onEvent((event) => events.push(event));
  const history = async (): Promise<
    Array<{ id?: string | number; method?: string; params?: unknown; result?: unknown }>
  > => {
    const log = await readFile(join(library, 'wire.jsonl'), 'utf8');
    return log
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
  };
  const ready = () =>
    vi.waitFor(
      async () => {
        expect((await ai.status()).state).toBe('ready');
      },
      { timeout: 4000 },
    );
  const waitForDone = (id: string, status: 'completed' | 'interrupted' | 'failed') =>
    vi.waitFor(
      () => expect(events).toContainEqual(expect.objectContaining({ id, kind: 'done', status })),
      { timeout: 4000 },
    );
  return {
    ai,
    client,
    contents,
    events,
    ready,
    history,
    launch,
    library: realpathSync(library),
    waitForDone,
  };
}

it('registers the music tools and continues in the same thread after a page tool result', async () => {
  const { ai, events, ready, history, launch, library, waitForDone } = await setup();
  const run = vi.fn(async () => ({ ok: true, text: 'Two tracks at 120 BPM.' }));
  ai.serveTools(run);
  await ready();
  ai.send({ id: 'request-a', context: 'Selected region r1.', text: 'Inspect the piece.' });
  await waitForDone('request-a', 'completed');
  expect(run).toHaveBeenCalledExactlyOnceWith({ name: 'get_project', input: {}, agent: 'codex' });
  expect(events.filter((event) => event.kind !== 'activity')).toMatchObject([
    { id: 'request-a', kind: 'started' },
    { id: 'request-a', kind: 'tool', name: 'get_project', ok: true },
    { id: 'request-a', kind: 'delta', text: 'Two tracks at 120 BPM.' },
    { id: 'request-a', kind: 'message', text: 'Two tracks at 120 BPM.' },
    { id: 'request-a', kind: 'done', status: 'completed' },
  ]);

  ai.send({ id: 'request-b', context: '', text: 'Continue.' });
  await waitForDone('request-b', 'completed');
  expect(launch).toHaveBeenCalledExactlyOnceWith(library);
  const log = await history();
  expect(log.slice(0, 5).map((entry) => entry.method)).toEqual([
    'initialize',
    'initialized',
    'account/read',
    'model/list',
    'thread/start',
  ]);
  expect(log[0]?.params).toMatchObject({ capabilities: { experimentalApi: true } });
  const threads = log.filter((entry) => entry.method === 'thread/start');
  expect(threads).toHaveLength(1);
  expect(threads[0]?.params).toMatchObject({
    cwd: library,
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
    runtimeWorkspaceRoots: [library],
    environments: [{ environmentId: 'local', cwd: library, runtimeWorkspaceRoots: [library] }],
    config: {
      web_search: 'disabled',
      sandbox_workspace_write: {
        writable_roots: [],
        network_access: false,
        exclude_tmpdir_env_var: true,
        exclude_slash_tmp: true,
      },
    },
    dynamicTools: TOOLS.map(({ name, description, input }) =>
      expect.objectContaining({
        type: 'function',
        name,
        description,
        inputSchema: input,
      }),
    ),
  });
  expect(JSON.stringify(threads[0]?.params)).toContain(instructions);
  const turns = log.filter((entry) => entry.method === 'turn/start').map((entry) => entry.params);
  expect(turns).toHaveLength(2);
  for (const turn of turns) {
    expect(turn).toMatchObject({
      threadId: 'thread-1',
      cwd: library,
      runtimeWorkspaceRoots: [library],
      environments: [{ environmentId: 'local', cwd: library, runtimeWorkspaceRoots: [library] }],
      approvalPolicy: 'never',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: [library],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    });
  }
  const firstInput = JSON.stringify(turns[0]);
  expect(firstInput).toContain('Selected region r1.');
  expect(firstInput.indexOf('Selected region r1.')).toBeLessThan(
    firstInput.indexOf('Inspect the piece.'),
  );
  expect(log.find((entry) => entry.id === 'approval')?.result).toMatchObject({
    decision: expect.stringMatching(/^(decline|cancel)$/),
  });
  expect(log.find((entry) => entry.id === 'tool')?.result).toEqual({
    success: true,
    contentItems: [{ type: 'inputText', text: 'Two tracks at 120 BPM.' }],
  });
});

it('returns a failed tool result after the page is silent for 30 seconds', async () => {
  const { ai, events, ready, history, waitForDone } = await setup();
  await ready();
  const received = new Promise<void>((resolve) => {
    ai.serveTools(() => {
      resolve();
      return new Promise(() => {});
    });
  });

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    ai.send({ id: 'timeout', context: '', text: 'Inspect the piece.' });
    await received;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(events.some((event) => event.kind === 'tool')).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
  } finally {
    vi.useRealTimers();
  }

  await waitForDone('timeout', 'completed');
  expect(events).toContainEqual(
    expect.objectContaining({ id: 'timeout', kind: 'tool', ok: false }),
  );
  expect((await history()).find((entry) => entry.id === 'tool')?.result).toMatchObject({
    success: false,
  });
});

it('steers and interrupts the active turn', async () => {
  const { ai, events, ready, history, waitForDone } = await setup();
  await ready();
  ai.send({ id: 'cue', context: '', text: 'Wait for my cue.' });
  await vi.waitFor(() =>
    expect(events).toContainEqual({ id: 'cue', kind: 'message', text: 'Waiting.' }),
  );
  ai.steer('cue', 'Add a rest.');
  await vi.waitFor(() =>
    expect(events).toContainEqual({ id: 'cue', kind: 'message', text: 'Add a rest.' }),
  );
  ai.stop('cue');
  await waitForDone('cue', 'interrupted');
  const log = await history();
  expect(log.find((entry) => entry.method === 'turn/steer')?.params).toMatchObject({
    threadId: 'thread-1',
    expectedTurnId: 'turn-1',
  });
  expect(log.find((entry) => entry.method === 'turn/interrupt')?.params).toMatchObject({
    threadId: 'thread-1',
    turnId: 'turn-1',
  });
});

it('declines a stale voice steer before writing even if the page still sees an active turn', async () => {
  const { ai, client, contents, events, ready, history } = await setup();
  await ready();
  const delivered = contents.send;
  const pending: AiEvent[] = [];
  vi.spyOn(contents, 'send').mockImplementation((channel, payload) => {
    const event = payload as AiEvent;
    if (channel === CHANNELS.aiEvent && event.kind === 'done') {
      pending.push(event);
      return true;
    }
    return delivered(channel, payload);
  });
  ai.send({ id: 'old', context: '', text: 'Finish now.' });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  expect(events.some((event) => event.kind === 'done')).toBe(false);
  expect(await client.invoke(CHANNELS.ai, 'steerVoice', 'old', 'Move the bass.')).toBe('not-sent');
  expect((await history()).filter((entry) => entry.method === 'turn/steer')).toHaveLength(0);
  delivered(CHANNELS.aiEvent, pending[0]);
  expect(events.at(-1)).toMatchObject({ id: 'old', kind: 'done' });
});

it('acknowledges the running voice steer exactly once on the expected app-server turn', async () => {
  const { ai, client, ready, history } = await setup();
  await ready();
  ai.send({ id: 'live', context: '', text: 'Wait for my cue.' });
  expect(await client.invoke(CHANNELS.ai, 'steerVoice', 'live', 'Move the bass.')).toBe('accepted');
  expect((await history()).filter((entry) => entry.method === 'turn/steer')).toMatchObject([
    { params: { expectedTurnId: 'turn-1', input: [{ type: 'text', text: 'Move the bass.' }] } },
  ]);
});

it('acknowledges a fresh spoken turn even when the app-server immediately completes it', async () => {
  const { client, ready, history, waitForDone } = await setup();
  await ready();
  const id = crypto.randomUUID();
  const answer = await client.invoke(CHANNELS.ai, 'sendVoice', {
    id,
    context: 'Selected bass.',
    text: 'Move the bass.',
  });
  expect(answer).toBe('accepted');
  await waitForDone(id, 'completed');
  expect((await history()).filter((entry) => entry.method === 'turn/start')).toMatchObject([
    { params: { input: [{ text: 'Selected bass.' }, { text: 'Move the bass.' }] } },
  ]);
});

it('declines a fresh voice start while the host has another turn, without sending it', async () => {
  const { client, ready, history } = await setup();
  await ready();
  const live = client.invoke(CHANNELS.ai, 'sendVoice', {
    id: crypto.randomUUID(),
    context: '',
    text: 'Wait for my cue.',
  });
  const next = await client.invoke(CHANNELS.ai, 'sendVoice', {
    id: crypto.randomUUID(),
    context: '',
    text: 'Move the bass.',
  });
  expect(next).toBe('not-sent');
  expect(await live).toBe('accepted');
  expect((await history()).filter((entry) => entry.method === 'turn/start')).toMatchObject([
    { params: { input: [{ text: 'Wait for my cue.' }] } },
  ]);
});

it.each(['sendVoice', 'steerVoice'])(
  'keeps a written %s uncertain when the app-server reply is lost',
  async (method) => {
    const { ai, client, ready, history, launch, events } = await setup();
    await ready();
    const steer = method === 'steerVoice';
    if (steer) {
      ai.send({ id: 'live', context: '', text: 'Wait for my cue.' });
      await vi.waitFor(() =>
        expect(events).toContainEqual({ id: 'live', kind: 'message', text: 'Waiting.' }),
      );
    }
    const child = launch.mock.results[0]!;
    if (child.type !== 'return') throw new Error('The fake server did not start.');
    child.value.stdout.pause();
    const args = steer
      ? ['live', 'Move the bass.']
      : [{ id: crypto.randomUUID(), context: '', text: 'Move the bass.' }];
    const result = client.invoke(CHANNELS.ai, method, ...args);
    await vi.waitFor(async () =>
      expect(
        (await history()).filter((entry) => entry.method === (steer ? 'turn/steer' : 'turn/start')),
      ).toHaveLength(1),
    );
    child.value.stdout.destroy();
    child.value.kill();
    expect(await result).toBe('unknown');
  },
);

it('ends the active request once on child exit and accepts a new request after restart', async () => {
  const { ai, events, ready, launch, history, waitForDone } = await setup();
  await ready();
  ai.send({ id: 'first', context: '', text: 'Simulate a crash.' });
  await waitForDone('first', 'failed');
  await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2), { timeout: 4000 });
  await ready();
  ai.send({ id: 'next', context: '', text: 'Continue.' });
  await waitForDone('next', 'completed');
  expect((await history()).find((entry) => entry.method === 'thread/resume')?.params).toMatchObject(
    { threadId: 'thread-1' },
  );
  expect(events.filter((event) => event.id === 'first' && event.kind === 'done')).toHaveLength(1);
});

it('restarts after each ready server exits without an intervening request', async () => {
  const { launch, ready } = await setup();
  await ready();
  for (const expectedLaunches of [2, 3]) {
    const child = launch.mock.results.at(-1);
    if (child?.type !== 'return') throw new Error('The fake server did not start.');
    expect(child.value.kill()).toBe(true);
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(expectedLaunches), {
      timeout: 2000,
    });
    await ready();
  }
});

it('stops retrying when both the initial startup and its retry fail', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const { ai, launch } = await setup('--different-policy');
    expect((await ai.status()).state).toBe('error');
    expect(launch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await ai.status()).state).toBe('error');
    expect(launch).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('registers tools on a new thread when the child exits before its first turn was saved', async () => {
  const { ai, ready, launch, history, waitForDone } = await setup('--missing-rollout');
  await ready();
  const first = launch.mock.results[0];
  if (first?.type !== 'return') throw new Error('The first fake server did not start.');
  first.value.kill();
  await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2), { timeout: 4000 });
  await ready();

  const run = vi.fn(async () => ({ ok: true, text: 'The project is empty.' }));
  ai.serveTools(run);
  ai.send({ id: 'after-restart', context: '', text: 'Inspect the piece.' });
  await waitForDone('after-restart', 'completed');
  expect(run).toHaveBeenCalledExactlyOnceWith({ name: 'get_project', input: {}, agent: 'codex' });

  const log = await history();
  expect(
    log.filter((entry) => entry.method?.startsWith('thread/')).map((entry) => entry.method),
  ).toEqual(['thread/start', 'thread/resume', 'thread/start']);
  expect(log.find((entry) => entry.method === 'thread/resume')?.params).toMatchObject({
    threadId: 'thread-1',
  });
  const retried = log.filter((entry) => entry.method === 'thread/start').at(-1);
  expect(retried?.params).toMatchObject({
    dynamicTools: TOOLS.map(({ name, input }) =>
      expect.objectContaining({ name, inputSchema: input }),
    ),
  });
  expect(log.find((entry) => entry.method === 'turn/start')?.params).toMatchObject({
    threadId: 'thread-2',
  });
});

it('shows the local login command when the account is signed out', async () => {
  const { ai } = await setup('--signed-out');
  await vi.waitFor(async () => {
    expect(await ai.status()).toMatchObject({
      state: 'signin',
      detail: expect.stringContaining('codex login'),
    });
  });
});

it('keeps turns disabled if the server applies a different workspace policy', async () => {
  const { ai, history, waitForDone } = await setup('--different-policy');
  await vi.waitFor(async () => {
    expect(await ai.status()).toMatchObject({
      state: 'error',
      detail: expect.stringContaining('offline library'),
    });
  });
  ai.send({ id: 'blocked', context: '', text: 'Inspect the piece.' });
  await waitForDone('blocked', 'failed');
  expect((await history()).some((entry) => entry.method === 'turn/start')).toBe(false);
});
