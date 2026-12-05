// Exercise the page's AI session through the host callbacks and the musician's real store.
import { expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { PPQ } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { compilePlan } from '../engine/plan.ts';
import type { HostAi } from '../host/api.ts';
import { createAiSession } from './session.ts';
import type { VoiceReceipt, VoiceTransport } from './voice.ts';

function setup(voice: Partial<VoiceTransport> = {}) {
  const offStatus = vi.fn();
  const offEvent = vi.fn();
  const host = {
    ...voice,
    status: async () => ({ state: 'ready' as const }),
    onStatus: vi.fn<HostAi['onStatus']>().mockReturnValue(offStatus),
    onEvent: vi.fn<HostAi['onEvent']>().mockReturnValue(offEvent),
    serveTools: vi.fn<HostAi['serveTools']>(),
    send: vi.fn<HostAi['send']>(),
    steer: vi.fn<HostAi['steer']>(),
    stop: vi.fn<HostAi['stop']>(),
    setModel: vi.fn<HostAi['setModel']>(),
  } satisfies HostAi;
  const store = createStore(demoProject);
  const deps = {
    store,
    engine: () => {
      throw new Error('These edits only need the store');
    },
    skills: { list: vi.fn(), guide: vi.fn(), trySkill: vi.fn() },
  };
  const session = createAiSession(host, deps);
  const emit = host.onEvent.mock.calls[0]![0];
  return { session, host, store, deps, emit, offStatus, offEvent };
}

it('sends the current focus, playhead, selection and loop in quarter notes', async () => {
  const { session, host, store, emit } = setup();
  await Promise.resolve();
  session.send('What is selected?');
  const [first] = host.send.mock.calls[0]!;
  expect(first.context).toContain('open region none');
  emit({ id: first.id, kind: 'done', status: 'completed' });

  store.setSession({
    focusedRegion: 'r1',
    playhead: 3.5 * PPQ,
    selection: {
      tracks: ['t1'],
      regions: ['r1'],
      notes: ['n2'],
      range: { start: PPQ, length: 2 * PPQ },
    },
  });
  store.commit({
    author: { kind: 'human' },
    ops: [{ op: 'setProject', loop: { enabled: true, start: 2 * PPQ, length: 4 * PPQ } }],
  });
  session.send('Add a bass line.');
  const [second] = host.send.mock.calls[1]!;
  expect(second.id).not.toBe(first.id);
  expect(second.text).toBe('Add a bass line.');
  for (const part of [
    'Playhead 3.5',
    'open region r1',
    'tracks t1, regions r1, notes n2, range start 1 length 2',
    'Loop on start 2 length 4',
  ]) {
    expect(second.context).toContain(part);
  }
  expect(second.context).not.toContain('Instrument:');
});

it('runs a page tool against the shared project and undoes its playable bass in one step', async () => {
  const { session, host, store } = setup();
  await Promise.resolve();
  session.send('Add a bass line.');
  const [run] = host.serveTools.mock.calls[0]!;
  const original = compilePlan(store.project, { version: 1 });
  const result = await run({
    name: 'apply_ops',
    agent: 'codex',
    input: {
      label: 'Add bass',
      ops: [
        { op: 'addTrack', name: 'Bass' },
        {
          op: 'addNoteRegion',
          track: 't3',
          start: 4,
          length: 4,
          notes: [{ pitch: 'C2', start: 0.5, length: 1 }],
        },
      ],
    },
  });
  expect(result.ok).toBe(true);
  expect(store.history).toMatchObject([
    { author: { kind: 'ai', agent: 'codex' }, label: 'Add bass' },
  ]);
  expect(compilePlan(store.project, { version: 2 }).tracks.at(-1)).toMatchObject({
    id: 't3',
    notes: [{ start: 4.5 * PPQ, length: PPQ, pitch: 36 }],
  });
  expect(store.undo()).toBe(true);
  expect(compilePlan(store.project, { version: 1 })).toEqual(original);
});

it('shows live activity and keeps steering and interruption attached to the active request', async () => {
  const { session, host, emit } = setup();
  await Promise.resolve();
  session.send('Write a bass line.');
  const [{ id }] = host.send.mock.calls[0]!;
  emit({ id, kind: 'started' });
  emit({ id, kind: 'activity', text: 'Writing bass' });
  emit({ id, kind: 'tool', name: 'apply_ops', summary: 'Added bass', ok: true });
  emit({ id, kind: 'delta', text: 'A bass' });
  emit({ id, kind: 'message', text: 'A bass line.' });
  session.steer('Keep it low.');
  session.stop();
  expect(host.steer).toHaveBeenCalledExactlyOnceWith(id, 'Keep it low.');
  expect(host.stop).toHaveBeenCalledExactlyOnceWith(id);
  emit({ id: 'another-request', kind: 'done', status: 'completed' });
  expect(session.busy.value).toBe(true);
  emit({ id, kind: 'done', status: 'interrupted' });
  expect(session.busy.value).toBe(false);
  expect(session.items.value).toMatchObject([
    { kind: 'human', text: 'Write a bass line.' },
    { kind: 'activity', text: 'Writing bass' },
    { kind: 'tool', name: 'apply_ops', ok: true },
    { kind: 'ai', text: 'A bass line.', partial: false },
    { kind: 'human', text: 'Keep it low.' },
    { kind: 'done', status: 'interrupted' },
  ]);
});

it('preserves a live status update when the initial read finishes later', async () => {
  const { host, session, offEvent, offStatus } = setup();
  const [update] = host.onStatus.mock.calls[0]!;
  update({ state: 'signin', detail: 'Please sign in' });
  await Promise.resolve();
  expect(session.status.value).toEqual({ state: 'signin', detail: 'Please sign in' });
  session.send('Unavailable');
  expect(host.send).not.toHaveBeenCalled();
  session.dispose();
  expect(offStatus).toHaveBeenCalledOnce();
  expect(offEvent).toHaveBeenCalledOnce();
});

it('runs each host tool call once against the currently mounted editor', async () => {
  const { session, host, store, deps } = setup();
  const [run] = host.serveTools.mock.calls[0]!;
  const addTrack = {
    name: 'apply_ops',
    agent: 'codex',
    input: { label: 'Add bass', ops: [{ op: 'addTrack', name: 'Bass' }] },
  };
  session.dispose();
  expect((await run(addTrack)).ok).toBe(false);
  const otherStore = createStore();
  const other = createAiSession(host, { ...deps, store: otherStore });
  expect(host.serveTools).toHaveBeenCalledOnce();
  expect((await run(addTrack)).ok).toBe(true);
  expect(otherStore.project.tracks.map((track) => track.name)).toEqual(['Bass']);
  expect(store.history).toHaveLength(0);
  other.dispose();
});

it('keeps stale spoken steering out of the conversation until an explicit fresh send', async () => {
  const steerVoice = vi.fn<VoiceTransport['steerVoice']>().mockResolvedValue('not-sent');
  const sendVoice = vi.fn<VoiceTransport['sendVoice']>().mockResolvedValue('accepted');
  const { session, host, emit } = setup({ sendVoice, steerVoice });
  await Promise.resolve();
  await session.sendVoice('Write bass.');
  const [{ id }] = sendVoice.mock.calls[0]!;
  const rejected = await session.sendVoice('Make it low.');
  expect(rejected).toEqual({ status: 'not-sent' });
  expect(steerVoice).toHaveBeenCalledExactlyOnceWith(id, 'Make it low.');
  expect(host.steer).not.toHaveBeenCalled();
  expect(session.items.value).toMatchObject([{ kind: 'human', text: 'Write bass.' }]);

  emit({ id, kind: 'done', status: 'completed' });
  expect(sendVoice).toHaveBeenCalledOnce();
  const retry = await session.sendVoice('Make it low.');
  expect(sendVoice).toHaveBeenCalledTimes(2);
  const [next] = sendVoice.mock.calls[1]!;
  expect(next).toMatchObject({ text: 'Make it low.', context: expect.any(String) });
  expect(next.id).not.toBe(id);
  expect(host.send).not.toHaveBeenCalled();
  expect(retry).toEqual({ status: 'accepted', id: next.id });
  expect(session.items.value).toMatchObject([
    { kind: 'human', id, text: 'Write bass.' },
    { kind: 'done', id },
    { kind: 'human', id: next.id, text: 'Make it low.' },
  ]);
});

function deferredReceipt() {
  let resolve!: (result: VoiceReceipt) => void;
  const promise = new Promise<VoiceReceipt>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('places a delayed positive steering receipt before the original turn’s completion', async () => {
  const receipt = deferredReceipt();
  const steerVoice = vi.fn(() => receipt.promise);
  const sendVoice = vi.fn<VoiceTransport['sendVoice']>().mockResolvedValue('accepted');
  const { session, host, emit } = setup({ steerVoice, sendVoice });
  await Promise.resolve();
  const initial = await session.sendVoice('Write bass.');
  const [{ id }] = sendVoice.mock.calls[0]!;
  expect(initial).toEqual({ status: 'accepted', id });
  emit({ id, kind: 'activity', text: 'Starting' });
  const pending = session.sendVoice('Add drums.');
  expect(steerVoice).toHaveBeenCalledExactlyOnceWith(id, 'Add drums.');
  emit({ id, kind: 'done', status: 'completed' });
  session.send('Start a new turn.');
  const [{ id: nextId }] = host.send.mock.calls[0]!;
  expect(session.items.value.filter((item) => item.kind === 'human')).toHaveLength(2);
  receipt.resolve('accepted');
  await expect(pending).resolves.toEqual({ status: 'accepted', id });
  expect(session.items.value).toMatchObject([
    { kind: 'human', id, text: 'Write bass.' },
    { kind: 'activity', id, text: 'Starting' },
    { kind: 'human', id, text: 'Add drums.' },
    { kind: 'done', id },
    { kind: 'human', id: nextId, text: 'Start a new turn.' },
  ]);
});

it.each(['unknown', 'reject'] as const)(
  'leaves no human item for a spoken steer with a %s receipt',
  async (mode) => {
    const steerVoice = vi.fn<VoiceTransport['steerVoice']>();
    if (mode === 'reject') steerVoice.mockRejectedValue(new Error('Mock IPC failure'));
    else steerVoice.mockResolvedValue('unknown');
    const { session, host } = setup({ steerVoice });
    await Promise.resolve();
    session.send('Continue.');
    await expect(session.sendVoice('Change course.')).resolves.toEqual({ status: 'unknown' });
    expect(host.steer).not.toHaveBeenCalled();
    expect(host.send).toHaveBeenCalledOnce();
    expect(session.items.value).toMatchObject([{ kind: 'human', text: 'Continue.' }]);
  },
);

it('keeps the regular composer usable when acknowledged voice steering is unavailable', async () => {
  const { session, host } = setup();
  await Promise.resolve();
  await expect(session.sendVoice('Start with speech.')).resolves.toEqual({ status: 'not-sent' });
  expect(session.items.value).toHaveLength(0);
  expect(session.busy.value).toBe(false);
  expect(host.send).not.toHaveBeenCalled();
  session.send('Type an instruction.');
  await expect(session.sendVoice('Speak another.')).resolves.toEqual({ status: 'not-sent' });
  expect(host.steer).not.toHaveBeenCalled();
  session.steer('Type another.');
  const [{ id }] = host.send.mock.calls[0]!;
  expect(host.steer).toHaveBeenCalledExactlyOnceWith(id, 'Type another.');
  expect(session.items.value).toMatchObject([
    { kind: 'human', text: 'Type an instruction.' },
    { kind: 'human', text: 'Type another.' },
  ]);
});

it('ignores late delivery after disposal and leaves the closed conversation intact', async () => {
  const receipt = deferredReceipt();
  const { session, host } = setup({ steerVoice: () => receipt.promise });
  await Promise.resolve();
  session.send('Continue.');
  const pending = session.sendVoice('Add cello.');
  session.dispose();
  receipt.resolve('accepted');
  await expect(pending).resolves.toEqual({ status: 'unknown' });
  await expect(session.sendVoice('One more.')).resolves.toEqual({ status: 'not-sent' });
  expect(host.send).toHaveBeenCalledOnce();
  expect(session.items.value).toMatchObject([{ kind: 'human', text: 'Continue.' }]);
});

it.each(['not-sent', 'unknown', 'throw'] as const)(
  'releases only the pending spoken turn after a %s start result and preserves normal input',
  async (outcome) => {
    const sendVoice = vi.fn<VoiceTransport['sendVoice']>();
    if (outcome === 'throw')
      sendVoice.mockImplementationOnce(() => {
        throw new Error('Mock transport unavailable');
      });
    else sendVoice.mockResolvedValueOnce(outcome);
    const { session, host } = setup({ sendVoice });
    await Promise.resolve();
    await expect(session.sendVoice('Try a spoken request.')).resolves.toEqual({
      status: outcome === 'throw' ? 'unknown' : outcome,
    });
    expect(session.items.value).toHaveLength(0);
    expect(session.busy.value).toBe(false);
    expect(host.send).not.toHaveBeenCalled();
    session.send('Continue by typing.');
    expect(session.items.value).toMatchObject([{ kind: 'human', text: 'Continue by typing.' }]);
    expect(host.send).toHaveBeenCalledOnce();
  },
);

it.each(['accepted', 'not-sent', 'unknown'] as const)(
  'preserves the newer active turn when a delayed spoken start resolves with %s',
  async (status) => {
    const receipt = deferredReceipt();
    const sendVoice = vi.fn<VoiceTransport['sendVoice']>(() => receipt.promise);
    const { session, host, emit } = setup({ sendVoice });
    await Promise.resolve();
    const pending = session.sendVoice('Add bass.');
    const [request] = sendVoice.mock.calls[0]!;
    expect(request).toMatchObject({
      text: 'Add bass.',
      context: expect.stringContaining('open region none'),
    });
    expect(session.busy.value).toBe(true);
    expect(session.items.value).toHaveLength(0);
    emit({ id: request.id, kind: 'activity', text: 'Preparing turn' });
    emit({ id: request.id, kind: 'done', status: 'completed' });
    expect(session.busy.value).toBe(false);
    session.send('Type a later request.');
    const [{ id: nextId }] = host.send.mock.calls[0]!;
    expect(session.items.value.filter((item) => item.kind === 'human')).toMatchObject([
      { id: nextId, text: 'Type a later request.' },
    ]);
    receipt.resolve(status);
    await expect(pending).resolves.toEqual(
      status === 'accepted' ? { status, id: request.id } : { status },
    );
    expect(session.busy.value).toBe(true);
    if (status === 'accepted') {
      expect(session.items.value).toMatchObject([
        { kind: 'human', id: request.id, text: 'Add bass.' },
        { kind: 'activity', id: request.id },
        { kind: 'done', id: request.id },
        { kind: 'human', id: nextId, text: 'Type a later request.' },
      ]);
    } else {
      expect(session.items.value.filter((item) => item.kind === 'human')).toMatchObject([
        { id: nextId, text: 'Type a later request.' },
      ]);
    }
    session.stop();
    expect(host.stop).toHaveBeenCalledExactlyOnceWith(nextId);
  },
);

it('publishes an accepted spoken start once when the host becomes unavailable before its receipt', async () => {
  const receipt = deferredReceipt();
  const sendVoice = vi.fn<VoiceTransport['sendVoice']>(() => receipt.promise);
  const { session, host } = setup({ sendVoice });
  await Promise.resolve();
  const pending = session.sendVoice('Add a piano.');
  const [{ id }] = sendVoice.mock.calls[0]!;
  const [update] = host.onStatus.mock.calls[0]!;
  update({ state: 'error', detail: 'Temporarily unavailable' });
  expect(session.items.value).toHaveLength(0);
  receipt.resolve('accepted');
  await expect(pending).resolves.toEqual({ status: 'accepted', id });
  expect(sendVoice).toHaveBeenCalledOnce();
  expect(host.send).not.toHaveBeenCalled();
  expect(session.items.value).toMatchObject([{ kind: 'human', id, text: 'Add a piano.' }]);
});
