// Exercise the page's AI session through the host callbacks and the musician's real store.
import { expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { PPQ } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { compilePlan } from '../engine/plan.ts';
import type { HostAi } from '../host/api.ts';
import { createAiSession } from './session.ts';

function setup() {
  const offStatus = vi.fn();
  const offEvent = vi.fn();
  const host = {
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
