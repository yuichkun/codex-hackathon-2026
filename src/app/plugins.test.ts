// Exercise the plugin controls with a real project store and scripted engine replies.
// No native plugin or audio device is required to verify the operations and saved state.
import { describe, expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import type { Project } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { compilePlan } from '../engine/plan.ts';
import type { EngineConnection, ParamInfo, PluginInfo } from '../engine/protocol.ts';
import { createPluginControls } from './plugins.ts';

const piano: PluginInfo = {
  format: 'VST3',
  uid: 'example-piano',
  name: 'Piano',
  vendor: 'Example',
  instrument: true,
};
const delay: PluginInfo = { ...piano, uid: 'example-delay', name: 'Delay', instrument: false };
const tone: ParamInfo = { id: 'tone', name: 'Tone', value: 0.4, text: '40%', default: 0.5 };

function setup(kind: EngineConnection['kind'] = 'native') {
  const store = createStore(demoProject);
  const request = vi.fn<EngineConnection['request']>();
  const send = vi.fn<EngineConnection['send']>();
  const onError = vi.fn();
  const engine: EngineConnection = {
    kind,
    send,
    request: request as typeof request & EngineConnection['request'],
    on: () => () => {},
  };
  const controls = createPluginControls(store, () => engine, onError);
  return { controls, store, request, send, onError };
}

describe('plugin controls', () => {
  it('lists plugins, inserts an instrument and effect, opens their editor and removes them', async () => {
    const { controls, request, send, store } = setup();
    request.mockResolvedValueOnce({ ev: 'plugins', re: 1, plugins: [piano, delay] });
    await controls.list();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'listPlugins' }));
    expect(controls.catalog.value).toEqual([piano, delay]);

    controls.insert('t1', piano);
    controls.insert('t1', delay);
    const { instrument, effects } = store.project.tracks[0]!;
    expect(instrument?.plugin.uid).toBe(piano.uid);
    expect(effects.map(({ plugin }) => plugin.uid)).toEqual([delay.uid]);
    controls.open(effects[0]!.id);
    expect(send).toHaveBeenCalledWith({ cmd: 'showPlugin', slot: effects[0]!.id, show: true });

    controls.remove('t1', instrument!.id);
    expect(store.project.tracks[0]!.instrument).toBeNull();
    expect(store.project.tracks[0]!.effects).toEqual(effects);
    controls.remove('t1', effects[0]!.id);
    expect(store.project.tracks[0]!.effects).toEqual([]);
  });

  it('tracks load status, reads native parameter metadata and keeps editor movement in the project', async () => {
    const { controls, request, store } = setup();
    controls.insert('t1', piano);
    const slot = store.project.tracks[0]!.instrument!.id;
    controls.onEvent({ ev: 'pluginStatus', slot, status: 'loading' });
    expect(controls.statuses.value[slot]?.status).toBe('loading');
    controls.onEvent({ ev: 'pluginStatus', slot, status: 'failed', message: 'Missing binary' });
    expect(controls.statuses.value[slot]).toMatchObject({
      status: 'failed',
      message: 'Missing binary',
    });

    request.mockResolvedValueOnce({ ev: 'params', re: 1, slot, params: [tone] });
    controls.onEvent({ ev: 'pluginStatus', slot, status: 'ready' });
    await vi.waitFor(() => expect(controls.params.value[slot]).toEqual([tone]));
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'getParams', slot }));

    controls.onEvent({ ev: 'paramChanged', slot, param: tone.id, value: 0.9 });
    expect(store.project.tracks[0]!.instrument!.params).toMatchObject({ tone: 0.9 });
  });

  it('undoes a slider drag in one step and creates a parameter line at the loop bounds', () => {
    const { controls, store } = setup();
    controls.insert('t2', delay);
    const slot = store.project.tracks[1]!.effects[0]!.id;
    controls.setParam('t2', slot, 'mix', 0.2, 'drag-1');
    controls.setParam('t2', slot, 'mix', 0.8, 'drag-1');
    expect(store.project.tracks[1]!.effects[0]!.params.mix).toBe(0.8);
    expect(store.undo()).toBe(true);
    expect(store.project.tracks[1]!.effects[0]!.params.mix).toBeUndefined();
    expect(store.redo()).toBe(true);

    store.commit({
      author: { kind: 'human' },
      ops: [{ op: 'setProject', loop: { start: 960, length: 1920 } }],
    });
    controls.makeLine('t2', slot, 'mix', 0.8);
    expect(store.project.tracks[1]!.lines).toContainEqual({
      target: { kind: 'param', slot, param: 'mix' },
      points: [
        { at: 960, value: 0.8 },
        { at: 2880, value: 0.8 },
      ],
    });
  });

  it('restores the loaded sound when the first parameter edit is undone', async () => {
    const { controls, request, store } = setup();
    controls.insert('t1', piano);
    const slot = store.project.tracks[0]!.instrument!.id;
    request.mockResolvedValueOnce({ ev: 'params', re: 1, slot, params: [tone] });
    await controls.loadParams(slot);
    controls.setParam('t1', slot, tone.id, 0.9, 'tone-drag');

    const edited = compilePlan(store.project, { version: 1 });
    controls.restoreParamDefaults(edited);
    expect(edited.tracks[0]!.instrument!.params.tone).toBe(0.9);
    store.undo();
    const restored = compilePlan(store.project, { version: 2 });
    controls.restoreParamDefaults(restored);
    expect(restored.tracks[0]!.instrument!.params.tone).toBe(tone.value);
  });

  it('captures every occupied slot across tracks before saving and retains the engine author', async () => {
    const { controls, request, store } = setup();
    controls.insert('t1', piano);
    controls.insert('t2', delay);
    const keySlot = store.project.tracks[0]!.instrument!.id;
    const fxSlot = store.project.tracks[1]!.effects[0]!.id;
    const states: Record<string, string> = { [keySlot]: 'cGlhbm8=', [fxSlot]: 'ZGVsYXk=' };
    request.mockImplementation(async (command) => {
      if (command.cmd !== 'getState') throw new Error('Expected getState');
      return { ev: 'state', re: command.id, slot: command.slot, state: states[command.slot]! };
    });
    const saved = await controls.capture(store.project);
    expect(request).toHaveBeenCalledTimes(2);
    expect(saved.tracks[0]!.instrument!.state).toBe(states[keySlot]);
    expect(saved.tracks[1]!.effects[0]!.state).toBe(states[fxSlot]);
    expect(store.history.at(-1)?.author).toEqual({ kind: 'engine' });
  });

  it.each([false, true])(
    'reopens the native editor value when Save precedes its notification (state already saved: %s)',
    async (stateAlreadySaved) => {
      const { controls, request, store } = setup();
      controls.insert('t1', piano);
      const slot = store.project.tracks[0]!.instrument!.id;
      controls.setParam('t1', slot, tone.id, 0.4);
      const state = 'MC44'; // Fake plugin state for tone = 0.8.
      if (stateAlreadySaved) {
        store.commit({
          author: { kind: 'engine' },
          ops: [{ op: 'setPlugin', track: 't1', slot, state }],
        });
      }
      // The editor moved, but paramChanged has not arrived at the project yet.
      request.mockImplementation(async (command) => {
        if (command.cmd === 'getState') return { ev: 'state', re: command.id, slot, state };
        if (command.cmd === 'getParams')
          return { ev: 'params', re: command.id, slot, params: [{ ...tone, value: 0.8 }] };
        throw new Error('Unexpected engine request');
      });

      const saved = await controls.capture(store.project);
      const reopened = createStore(saved);
      const instrument = compilePlan(reopened.project, { version: 1 }).tracks[0]!.instrument!;
      expect(instrument.state).toBe(state);
      expect(instrument.params.tone).toBe(0.8);
    },
  );

  it('preserves the fixed value under automation and captures other native edits on Save', async () => {
    const { controls, request, store } = setup();
    controls.insert('t1', piano);
    const slot = store.project.tracks[0]!.instrument!.id;
    controls.setParam('t1', slot, 'tone', 0.2);
    controls.setParam('t1', slot, 'mix', 0.4);
    controls.makeLine('t1', slot, 'tone', 0.8);
    store.setSession({ playing: true });

    // Automation drives tone. The editor changed mix before its notification arrived.
    request.mockImplementation(async (command) => {
      if (command.cmd === 'getState') return { ev: 'state', re: command.id, slot, state: 'MC44' };
      if (command.cmd === 'getParams')
        return {
          ev: 'params',
          re: command.id,
          slot,
          params: [
            { ...tone, value: 0.8 },
            { ...tone, id: 'mix', name: 'Mix', value: 0.8 },
          ],
        };
      throw new Error('Unexpected engine request');
    });

    const saved = await controls.capture(store.project);
    const reopened = createStore(JSON.parse(JSON.stringify(saved)) as Project);
    const target = { kind: 'param', slot, param: 'tone' } as const;
    expect(reopened.project.tracks[0]!.lines).toContainEqual({
      target,
      points: [
        { at: saved.loop.start, value: 0.8 },
        { at: saved.loop.start + saved.loop.length, value: 0.8 },
      ],
    });
    const removed = reopened.commit({
      author: { kind: 'human' },
      ops: [{ op: 'setLine', track: 't1', target, points: [] }],
    });
    expect(removed.ok).toBe(true);
    const track = compilePlan(reopened.project, { version: 1 }).tracks[0]!;
    expect(track.instrument!.params).toMatchObject({ tone: 0.2, mix: 0.8 });
  });

  it('keeps a slider edit that has not reached the native engine when Save starts', async () => {
    const { controls, request, store } = setup();
    controls.insert('t1', piano);
    const slot = store.project.tracks[0]!.instrument!.id;
    controls.setParam('t1', slot, tone.id, 0.4);
    const sentProject = store.project;
    controls.setParam('t1', slot, tone.id, 0.6);
    request.mockImplementation(async (command) => {
      if (command.cmd === 'getState') return { ev: 'state', re: command.id, slot, state: 'MC40' };
      if (command.cmd === 'getParams')
        return { ev: 'params', re: command.id, slot, params: [tone] };
      throw new Error('Unexpected engine request');
    });

    const saved = await controls.capture(store.project, sentProject);
    const reopened = createStore(saved);
    const instrument = compilePlan(reopened.project, { version: 1 }).tracks[0]!.instrument!;
    expect(instrument.params.tone).toBe(0.6);
  });

  it('saves the requested snapshot while a later edit removes its slot', async () => {
    const { controls, request, store } = setup();
    controls.insert('t1', piano);
    const snapshot = store.project;
    const slot = snapshot.tracks[0]!.instrument!.id;
    request.mockResolvedValueOnce({ ev: 'state', re: 1, slot, state: 'bGl2ZQ==' });
    const saving = controls.capture(snapshot);
    controls.remove('t1', slot);
    const result = await saving;
    expect(result.tracks[0]!.instrument?.state).toBe('bGl2ZQ==');
    expect(store.project.tracks[0]!.instrument).toBeNull();
    expect(store.history.at(-1)?.author).toEqual({ kind: 'human' });
  });

  it('preserves both slots if one state request fails', async () => {
    const { controls, request, store } = setup();
    controls.insert('t1', piano);
    controls.insert('t2', delay);
    const before = store.project;
    const keySlot = before.tracks[0]!.instrument!.id;
    request.mockImplementation(async (command) => {
      if (command.cmd !== 'getState' || command.slot !== keySlot)
        throw new Error('Slot unavailable');
      return { ev: 'state', re: command.id, slot: keySlot, state: 'cGlhbm8=' };
    });
    await expect(controls.capture(before)).rejects.toThrow();
    expect(store.project).toEqual(before);
  });

  it('shows an empty stand-in catalog and preserves saved native states on the stand-in', async () => {
    const { controls, request, store } = setup('fake');
    request.mockResolvedValueOnce({ ev: 'plugins', re: 1, plugins: [] });
    await controls.list();
    expect(controls.catalog.value).toEqual([]);
    controls.insert('t1', piano);
    const slot = store.project.tracks[0]!.instrument!.id;
    store.commit({
      author: { kind: 'engine' },
      ops: [{ op: 'setPlugin', track: 't1', slot, state: 'cGlhbm8=' }],
    });
    const saved = await controls.capture(store.project);
    expect(saved.tracks[0]!.instrument!.state).toBe('cGlhbm8=');
    expect(request.mock.calls.map(([command]) => command.cmd)).not.toContain('getState');
  });
});
