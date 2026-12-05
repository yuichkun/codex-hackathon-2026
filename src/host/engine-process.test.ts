// Exercise the native host transport through a real child and a loopback socket.
// No Electron window, plugin or platform-specific engine is needed.
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test';
import type { EngineEvent, Plan } from '../engine/protocol.ts';
import { startEngine } from './engine-process.ts';

const fixture = new URL('./testing/fake-engine.mjs', import.meta.url);
const ready = {
  ev: 'ready',
  protocol: 1,
  engine: 'fake',
  sampleRate: 48000,
  build: '音',
} as const;

async function setup(startup: 'normal' | 'fail-once' | 'missing' = 'normal') {
  const directory = await mkdtemp(join(tmpdir(), 'engine-process-test-'));
  const binary = join(directory, 'engine.mjs');
  if (startup !== 'missing') {
    await copyFile(fixture, binary);
    await chmod(binary, 0o700);
  }
  if (startup === 'fail-once') await writeFile(join(directory, 'fail-once'), '');
  const events: EngineEvent[] = [];
  const engine = startEngine(binary, (event) => events.push(event));
  onTestFinished(async () => {
    try {
      await engine.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  return { directory, engine, events };
}

function waitForEvent(events: EngineEvent[], event: EngineEvent) {
  return vi.waitFor(() => expect(events).toContainEqual(event), { timeout: 4000, interval: 10 });
}

describe('native engine transport', () => {
  it('queues a command during startup, decodes a split UTF-8 line and forwards both replies', async () => {
    const { engine, events } = await setup();
    engine.send({ cmd: 'seek', ticks: 1234 });
    await waitForEvent(events, { ev: 'levels', tracks: {}, master: -120 });
    expect(events).toEqual([
      ready,
      { ev: 'position', ticks: 1234, playing: false },
      { ev: 'levels', tracks: {}, master: -120 },
    ]);
  });

  it('restarts a crashed child and restores the last plan before serving requests', async () => {
    const { directory, engine, events } = await setup();
    await waitForEvent(events, ready);
    const originalPid = Number(await readFile(join(directory, 'pid'), 'utf8'));
    const latest: Plan = {
      version: 2,
      meter: { numerator: 7, denominator: 8 },
      loop: { enabled: true, start: 0, length: 3360 },
      tracks: [],
      ppq: 960,
      tempoBpm: 144,
    };
    engine.send({ cmd: 'setPlan', plan: { ...latest, version: 1 } });
    engine.send({ cmd: 'setPlan', plan: latest });
    engine.send({ cmd: 'getState', id: 1, slot: 'test' });
    const state = { ev: 'state', re: 1, slot: 'test', state: JSON.stringify(latest) } as const;
    await waitForEvent(events, state);

    process.kill(originalPid, 'SIGKILL');
    await vi.waitFor(() => expect(events.filter((e) => e.ev === 'ready')).toHaveLength(2), {
      timeout: 4000,
      interval: 10,
    });
    expect(events).toContainEqual({ ev: 'error', message: expect.any(String) });
    expect(Number(await readFile(join(directory, 'pid'), 'utf8'))).not.toBe(originalPid);
    engine.send({ cmd: 'getState', id: 2, slot: 'test' });
    await waitForEvent(events, { ...state, re: 2 });
  });

  it('rejects queued requests once on startup failure and preserves queued transport commands', async () => {
    const { engine, events } = await setup('fail-once');
    engine.send({ cmd: 'listPlugins', id: 1 });
    engine.send({ cmd: 'seek', ticks: 960 });
    engine.send({ cmd: 'listPlugins', id: 2 });

    for (const re of [1, 2]) {
      await waitForEvent(events, { ev: 'error', re, message: expect.any(String) });
    }
    await waitForEvent(events, { ev: 'position', ticks: 960, playing: false });
    engine.send({ cmd: 'listPlugins', id: 3 });
    await waitForEvent(events, { ev: 'plugins', re: 3, plugins: [] });
    await engine.close();

    for (const re of [1, 2]) {
      expect(events.filter((event) => 're' in event && event.re === re)).toEqual([
        { ev: 'error', re, message: expect.any(String) },
      ]);
    }
  });

  it('sends quit to the running child and waits for it to stop', async () => {
    const { directory, engine, events } = await setup();
    await waitForEvent(events, ready);
    const pid = await readFile(join(directory, 'pid'), 'utf8');
    await engine.close();
    expect(await readFile(join(directory, 'quit'), 'utf8')).toBe(pid);
    expect(() => process.kill(Number(pid), 0)).toThrow(/ESRCH/);
    expect(events).toEqual([ready]);
  });

  it('honors a quit command from the page without restarting', async () => {
    const { directory, engine, events } = await setup();
    await waitForEvent(events, ready);
    const pid = await readFile(join(directory, 'pid'), 'utf8');
    engine.send({ cmd: 'quit' });

    await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow(/ESRCH/));
    expect(await readFile(join(directory, 'quit'), 'utf8')).toBe(pid);
    // Give the supervisor a chance to report a crash or start a replacement.
    await delay(400);
    expect(await readFile(join(directory, 'pid'), 'utf8')).toBe(pid);
    expect(events).toEqual([ready]);
  });

  it('reports a missing executable once', async () => {
    const { engine, events } = await setup('missing');
    await vi.waitFor(() => expect(events).toHaveLength(1));
    await engine.close();
    expect(events).toEqual([{ ev: 'error', message: expect.any(String) }]);
  });
});
