// Exercise both ends of a real MessageChannel with the same packets as the sandboxed frame.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { ControlValue } from '../core/schema.ts';
import type { SkillContext, SkillOutput } from './kit.ts';
import { createSurfaceBridge } from './surface-frame.ts';

const context: SkillContext = {
  ppq: 960,
  tempoBpm: 96,
  meter: { numerator: 4, denominator: 4 },
  beatTicks: 960,
  barTicks: 3840,
  regionStart: 0,
  track: { id: 't1', name: 'Drums', instrument: null },
  surroundings: [],
};
const output: SkillOutput = {
  notes: [{ start: 0, length: 480, pitch: 42, velocity: 80, startOffset: -10 }],
  controllers: [{ at: 0, controller: 64, value: 127 }],
};
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});

function fixture() {
  const { port1, port2 } = new MessageChannel();
  const handlers = {
    values: vi.fn(),
    audition: vi.fn(),
    ready: vi.fn(),
    error: vi.fn(),
    preview: vi.fn(async (_patch: Record<string, ControlValue>): Promise<SkillOutput> => output),
  };
  const bridge = createSurfaceBridge(port1, handlers);
  port2.start();
  cleanups.push(() => {
    bridge.dispose();
    port2.close();
  });
  function received(): Promise<unknown> {
    return new Promise((resolve) =>
      port2.addEventListener('message', (event) => resolve(event.data), { once: true }),
    );
  }
  // The ready packet follows all messages sent here on the same ordered channel.
  function deliver(...messages: unknown[]) {
    const delivered = new Promise<void>((resolve) =>
      handlers.ready.mockImplementationOnce(resolve),
    );
    for (const message of messages) port2.postMessage(message);
    port2.postMessage({ type: 'ready' });
    return delivered;
  }
  return { bridge, handlers, received, deliver };
}

describe('custom surface bridge', () => {
  it('keeps monitoring a responsive frame and stops after three unanswered pings', async () => {
    const { bridge, received, deliver } = fixture();
    for (let i = 0; i < 4; i++) {
      const next = received();
      expect(bridge.ping()).toBe(true);
      expect(await next).toEqual({ type: 'ping' });
      await deliver({ type: 'pong' });
    }
    for (let i = 0; i < 3; i++) {
      const next = received();
      expect(bridge.ping()).toBe(true);
      expect(await next).toEqual({ type: 'ping' });
    }
    expect(bridge.ping()).toBe(false);
    const next = received();
    bridge.update({}, context, { width: 0, height: 0 });
    expect(await next).toMatchObject({ type: 'state' });
    bridge.resetHeartbeat();
    expect(bridge.ping()).toBe(true);
    bridge.dispose();
    expect(bridge.ping()).toBe(false);
  });

  it('sends current state and size, including nested reactive control values', async () => {
    const { bridge, received } = fixture();
    const update = received();
    const values = { xy: new Proxy([0.1, 0.8], {}) };
    const size = { width: 420, height: 200 };
    bridge.update(values, context, size);
    expect(await update).toEqual({ type: 'state', values: { xy: [0.1, 0.8] }, context, size });
  });

  it('forwards edits and ends a live gesture through commit or the final set', async () => {
    const { handlers, deliver } = fixture();
    const patch = { xy: [0.5, 0.9], pattern: [[true, false]], name: 'Swing', enabled: false };
    await deliver(
      { type: 'set', patch, live: true },
      { type: 'commit' },
      { type: 'set', patch: { density: 2 }, live: true },
      { type: 'set', patch: { density: 3 }, live: false },
      { type: 'commit' },
    );
    expect(handlers.values.mock.calls).toEqual([
      [patch, { live: true }],
      [{}, { live: false }],
      [{ density: 2 }, { live: true }],
      [{ density: 3 }, { live: false }],
    ]);
  });

  it('pairs overlapping previews with the requesting ID and returns errors to the frame', async () => {
    const { handlers, deliver, received } = fixture();
    let resolveFirst: (output: SkillOutput) => void = () => {
      throw new Error('Missing preview');
    };
    handlers.preview.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    handlers.preview.mockRejectedValueOnce(new Error('Skill unavailable'));
    const failed = received();
    await deliver(
      { type: 'preview', id: 7, patch: {} },
      { type: 'preview', id: 8, patch: { seed: 8 } },
    );
    expect(await failed).toEqual({ type: 'previewError', id: 8, message: 'Skill unavailable' });
    const succeeded = received();
    resolveFirst(output);
    expect(await succeeded).toEqual({ type: 'previewResult', id: 7, output });
    expect(handlers.values).not.toHaveBeenCalled();
  });

  it('reports invalid messages before they reach editing, preview or playback', async () => {
    const { handlers, deliver, received } = fixture();
    const failed = received();
    await deliver(
      { type: 'set', live: 'yes', patch: { xy: [0, 1] } },
      { type: 'set', live: true, patch: { xy: [0, 'x'] } },
      { type: 'audition', output: { notes: [{ start: 0, length: 10, pitch: 150 }] } },
      {
        type: 'audition',
        output: { notes: [], controllers: [{ at: 0, controller: 64, value: 'on' }] },
      },
      { type: 'preview', id: 1, patch: ['bad'] },
    );
    expect(await failed).toMatchObject({ type: 'previewError', id: 1 });
    expect(handlers.error).toHaveBeenCalledTimes(4);
    expect(handlers.preview).not.toHaveBeenCalled();
    expect(handlers.values).not.toHaveBeenCalled();
    expect(handlers.audition).not.toHaveBeenCalled();
  });

  it('ends active edits and auditions on teardown, just once', async () => {
    const { handlers, deliver, bridge } = fixture();
    await deliver(
      { type: 'audition', output },
      { type: 'audition', output: null },
      { type: 'audition', output },
      { type: 'set', patch: { seed: 4 }, live: true },
    );
    bridge.dispose();
    bridge.dispose();
    expect(handlers.audition.mock.calls).toEqual([[output], [null], [output], [null]]);
    expect(handlers.values.mock.calls).toEqual([
      [{ seed: 4 }, { live: true }],
      [{}, { live: false }],
    ]);
  });

  it('relays frame errors and stops the previous audition', async () => {
    const { handlers, deliver } = fixture();
    await deliver(
      { type: 'audition', output },
      { type: 'error', message: 'Could not mount surface.' },
    );
    expect(handlers.error).toHaveBeenCalledWith('Could not mount surface.');
    expect(handlers.audition.mock.calls).toEqual([[output], [null]]);
  });
});
