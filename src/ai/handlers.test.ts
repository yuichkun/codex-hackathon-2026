// Exercise the tools through the same RunTool entry point used by the page's AI bridge.
// Engine replies and store commits are controlled independently of the transport and history.
import { describe, expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import type { Store } from '../core/ops.ts';
import { emptySession, PPQ, type Session } from '../core/schema.ts';
import type { EngineConnection } from '../engine/protocol.ts';
import { createToolHandlers } from './handlers.ts';

function setup() {
  const project = structuredClone(demoProject);
  const session = emptySession();
  const store = {
    project,
    session,
    history: [],
    commit: vi.fn<Store['commit']>(),
    setSession: vi.fn((patch: Partial<Session>) => {
      Object.assign(session, patch);
    }),
    undo: () => false,
    redo: () => false,
    load: () => {},
    subscribe: () => () => {},
  } satisfies Store;
  const request = vi.fn<EngineConnection['request']>();
  const engine = {
    kind: 'fake',
    send: vi.fn<EngineConnection['send']>(),
    // Vitest flattens the generic reply type when constructing this mock.
    request: request as typeof request & EngineConnection['request'],
    on: () => () => {},
  } satisfies EngineConnection;
  const skills = {
    list: vi.fn(async () => 'pulse: Organizes a rhythm.'),
    guide: vi.fn(async () => 'Write a rule in skill.ts.'),
    trySkill: vi.fn(async () => ({ ok: true, text: '3 notes' })),
  };
  const run = createToolHandlers({ store, engine: () => engine, skills });
  const call = (name: string, input: unknown = {}) => run({ name, input, agent: 'voice' });
  return { store, engine, skills, call };
}

describe('page tools', () => {
  it('reads the current project and region from the store on each call', async () => {
    const { store, call } = setup();
    expect(await call('get_project')).toMatchObject({
      ok: true,
      text: expect.stringContaining('Demo'),
    });
    store.project.name = 'Second take';
    expect((await call('get_project')).text).toContain('Second take');
    expect(await call('get_region', { region: 'r1' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('C4'),
    });
    expect(await call('get_region', { region: 'missing' })).toMatchObject({
      ok: false,
      text: expect.stringContaining('missing'),
    });
  });

  it('commits one attributed transaction and returns the created IDs', async () => {
    const { store, call } = setup();
    store.commit.mockReturnValue({ ok: true, project: store.project, created: ['t3', 'r3'] });
    const track = { op: 'addTrack', name: 'Bass' };
    const result = await call('apply_ops', {
      label: 'Add bass',
      ops: [track, { op: 'addNoteRegion', track: 't3', start: 1.5, length: 2 }],
    });
    expect(store.commit).toHaveBeenCalledTimes(1);
    expect(store.commit).toHaveBeenCalledWith({
      label: 'Add bass',
      author: { kind: 'ai', agent: 'voice' },
      ops: [track, { op: 'addNoteRegion', track: 't3', start: PPQ * 1.5, length: PPQ * 2 }],
    });
    expect(result.ok).toBe(true);
    expect(result.text).toContain('t3');
    expect(result.text).toContain('r3');
  });

  it('can apply audio times read from get_region at the project tempo', async () => {
    const { store, call } = setup();
    const file = 'audio/piano.wav';
    store.project.tracks[0]!.regions.push({
      id: 'r3',
      kind: 'audio',
      source: { kind: 'manual' },
      start: 0,
      length: 3 * PPQ,
      mute: false,
      audio: { file, durationSec: 2.4 },
      offsetSec: 0.6,
      gainDb: -6,
    });
    const description = await call('get_region', { region: 'r3' });
    expect(description.ok).toBe(true);
    const offset = Number(/file offset ([\d.]+)/i.exec(description.text)?.[1]);
    const duration = Number(/file length ([\d.]+)/i.exec(description.text)?.[1]);
    expect([offset, duration]).toEqual([1, 4]);

    store.commit.mockReturnValue({ ok: true, project: store.project, created: [null, 'r4'] });
    const result = await call('apply_ops', {
      label: 'Reuse the audio excerpt',
      ops: [
        { op: 'setRegion', region: 'r3', offsetSec: offset },
        {
          op: 'addAudioRegion',
          track: 't1',
          start: 4,
          audio: { file, durationSec: duration },
          offsetSec: offset,
        },
      ],
    });
    expect(result.ok).toBe(true);
    expect(store.commit.mock.calls[0]?.[0].ops).toEqual([
      { op: 'setRegion', region: 'r3', offsetSec: 0.6 },
      {
        op: 'addAudioRegion',
        track: 't1',
        start: 4 * PPQ,
        audio: { file, durationSec: 2.4 },
        offsetSec: 0.6,
      },
    ]);
  });

  it('uses the tempo in effect at each audio edit within a single transaction', async () => {
    const { store, call } = setup();
    store.commit.mockReturnValue({ ok: true, project: store.project, created: ['r3', null, null] });
    const result = await call('apply_ops', {
      label: 'Change tempo and move the sample offset',
      ops: [
        {
          op: 'addAudioRegion',
          track: 't1',
          start: 0,
          audio: { file: 'audio/piano.wav', durationSec: 4 },
        },
        { op: 'setProject', tempoBpm: 120 },
        { op: 'setRegion', region: 'r3', offsetSec: 1 },
      ],
    });
    expect(result.ok).toBe(true);
    expect(store.commit).toHaveBeenCalledTimes(1);
    expect(store.commit.mock.calls[0]?.[0].ops).toEqual([
      {
        op: 'addAudioRegion',
        track: 't1',
        start: 0,
        audio: { file: 'audio/piano.wav', durationSec: 2.4 },
      },
      { op: 'setProject', tempoBpm: 120 },
      { op: 'setRegion', region: 'r3', offsetSec: 0.5 },
    ]);
  });

  it('identifies an invalid second op before committing the first', async () => {
    const { store, call } = setup();
    const result = await call('apply_ops', {
      label: 'Add material',
      ops: [{ op: 'addTrack' }, { op: 'addNotes', notes: 'broken' }],
    });
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/\b2\b/);
    expect(store.commit).not.toHaveBeenCalled();
  });

  it('reports the failing operation number and the original store error', async () => {
    const { store, call } = setup();
    store.commit.mockReturnValue({
      ok: false,
      error: {
        code: 'not_found',
        index: 1,
        message: 'Track ghost does not exist.',
      },
    });
    const result = await call('apply_ops', {
      label: 'Edit tracks',
      ops: [{ op: 'addTrack' }, { op: 'removeTrack', track: 'ghost' }],
    });
    expect(store.commit).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/\b2\b/);
    expect(result.text).toContain('Track ghost does not exist.');
  });

  it('routes transport commands, leaving session position to engine events', async () => {
    const { engine, store, call } = setup();
    for (const action of ['play', 'stop'])
      expect((await call('transport', { action })).ok).toBe(true);
    expect((await call('transport', { action: 'seek', at: 0.5 })).ok).toBe(true);
    expect(engine.send.mock.calls.map(([command]) => command)).toEqual([
      { cmd: 'play' },
      { cmd: 'stop' },
      { cmd: 'seek', ticks: PPQ / 2 },
    ]);
    expect(store.setSession).not.toHaveBeenCalled();
  });

  it('updates only requested focus fields and can clear the arm and editor', async () => {
    const { engine, store, call } = setup();
    const range = { start: 0, length: 2 * PPQ };
    store.session.selection = { tracks: ['t1'], regions: ['r1'], notes: ['n1'], range };
    expect(
      (await call('set_focus', { selectTracks: ['t2'], region: 'r2', armTrack: 't2' })).ok,
    ).toBe(true);
    expect(store.session).toMatchObject({
      selection: { tracks: ['t2'], regions: ['r1'], notes: ['n1'], range },
      armedTrack: 't2',
      focusedRegion: 'r2',
    });
    expect(engine.send).toHaveBeenCalledWith({ cmd: 'arm', track: 't2' });
    expect((await call('set_focus', { selectRegions: [], region: null, armTrack: null })).ok).toBe(
      true,
    );
    expect(store.session).toMatchObject({
      selection: { tracks: ['t2'], regions: [], notes: ['n1'], range },
      focusedRegion: null,
      armedTrack: null,
    });
    expect(engine.send).toHaveBeenCalledWith({ cmd: 'arm', track: null });
    expect(store.commit).not.toHaveBeenCalled();
  });

  it('rejects a missing selection ID without partially changing focus or MIDI routing', async () => {
    const { engine, store, call } = setup();
    const result = await call('set_focus', {
      region: 'r1',
      armTrack: 't1',
      selectTracks: ['unknown'],
    });
    expect(result.ok).toBe(false);
    expect(store.setSession).not.toHaveBeenCalled();
    expect(engine.send).not.toHaveBeenCalled();
  });

  it('finds plug-ins by vendor or name and exposes their engine identifiers', async () => {
    const { engine, call } = setup();
    engine.request.mockResolvedValue({
      ev: 'plugins',
      re: 1,
      plugins: [
        { format: 'AU', uid: 'harp-au', name: 'Harp', vendor: 'Amber', instrument: true },
        { format: 'VST3', uid: 'room-vst', name: 'Room', vendor: 'Ocean', instrument: false },
      ],
    });
    for (const search of ['AMBER', 'arp']) {
      const result = await call('list_plugins', { search });
      expect(result.ok).toBe(true);
      expect(result.text).toContain('harp-au');
      expect(result.text).not.toContain('room-vst');
    }
    expect((await call('list_plugins')).text).toContain('room-vst');
    expect(engine.request).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'listPlugins' }));
  });

  it('returns parameter IDs, normalized values, and displayed units', async () => {
    const { engine, store, call } = setup();
    store.project.tracks[0]!.instrument = {
      id: 's1',
      plugin: { format: 'AU', uid: 'harp-au', name: 'Harp' },
      bypass: false,
      params: {},
    };
    engine.request.mockResolvedValue({
      ev: 'params',
      re: 1,
      slot: 's1',
      params: [{ id: 'p12', name: 'Cutoff', value: 0.5, default: 0, text: '440 Hz' }],
    });
    const result = await call('get_plugin_params', { slot: 's1' });
    expect(result.ok).toBe(true);
    for (const field of ['p12', 'Cutoff', '0.5', '440 Hz']) expect(result.text).toContain(field);
    expect(engine.request).toHaveBeenCalledWith(
      expect.objectContaining({ cmd: 'getParams', slot: 's1' }),
    );
  });

  it('renders the requested quarter-note range and classifies a zero dB peak as clipping', async () => {
    const { engine, call } = setup();
    const rendered = {
      ev: 'rendered',
      re: 1,
      peakDb: -3.2,
      rmsDb: -14.5,
      seconds: 1.2,
      file: '',
    } as const;
    engine.request
      .mockResolvedValueOnce(rendered)
      .mockResolvedValueOnce({ ...rendered, peakDb: 0 });
    const [quiet, loud] = await Promise.all([
      call('listen', { start: 1.5, length: 2, tracks: ['t1'] }),
      call('listen', { start: 0, length: 2 }),
    ]);
    expect(quiet.ok).toBe(true);
    for (const value of ['-3.2', '-14.5', '2 quarter notes', 'no clipping'])
      expect(quiet.text.toLowerCase()).toContain(value);
    expect(loud.ok).toBe(true);
    expect(loud.text).toMatch(/clip/i);
    expect(loud.text).not.toMatch(/no clipping/i);
    const [first, second] = engine.request.mock.calls.map(([command]) => command);
    expect(first).toMatchObject({
      cmd: 'render',
      start: PPQ * 1.5,
      length: PPQ * 2,
      tracks: ['t1'],
      file: '',
    });
    expect(second).toMatchObject({ cmd: 'render', start: 0, length: PPQ * 2, file: '' });
    expect(second?.cmd === 'render' && second.tracks).toBeUndefined();
    expect(first?.id).not.toEqual(second?.id);
  });

  it('reports measured duration in quarter notes using the tempo when rendering began', async () => {
    const { store, engine, call } = setup();
    engine.request.mockResolvedValue({
      ev: 'rendered',
      re: 1,
      file: '',
      peakDb: -3,
      rmsDb: -10,
      seconds: 2.4,
    });
    // Request more than the measured length so echoing the requested range cannot pass.
    const listening = call('listen', { start: 0, length: 8 });
    expect(engine.request).toHaveBeenCalledTimes(1);
    store.project.tempoBpm = 120;
    const result = await listening;
    expect(result.ok).toBe(true);
    expect(result.text).toMatch(/\b4 quarter notes\b/i);
  });

  it('delegates skill discovery, the guide and previewing to the library', async () => {
    const { store, skills, call } = setup();
    expect(await call('list_skills')).toEqual({ ok: true, text: 'pulse: Organizes a rhythm.' });
    expect(await call('skill_guide')).toEqual({ ok: true, text: 'Write a rule in skill.ts.' });
    expect(await call('try_skill', { skill: 'pulse' })).toEqual({ ok: true, text: '3 notes' });
    expect(skills.trySkill).toHaveBeenCalledWith(
      expect.objectContaining({
        skill: 'pulse',
        lengthTicks: 16 * PPQ,
        values: {},
      }),
    );
    skills.trySkill.mockResolvedValue({ ok: false, text: 'Rule could not build.' });
    const preview = await call('try_skill', {
      skill: 'pulse',
      values: { density: 3 },
      length: 0.5,
      seed: 7,
    });
    expect(preview).toEqual({ ok: false, text: 'Rule could not build.' });
    expect(skills.trySkill).toHaveBeenCalledWith(
      expect.objectContaining({
        skill: 'pulse',
        lengthTicks: PPQ / 2,
        values: { density: 3 },
        seed: 7,
      }),
    );
    expect(store.commit).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown_tool', {}],
    ['get_project', null],
    ['apply_ops', { label: 'No changes', ops: [] }],
    ['transport', { action: 'seek' }],
    ['listen', { start: 0, length: 0 }],
    ['try_skill', { skill: 'pulse', length: -1 }],
  ])('returns a failure for invalid %s calls without side effects', async (name, input) => {
    const { store, engine, skills, call } = setup();
    expect(await call(String(name), input)).toMatchObject({
      ok: false,
      text: expect.stringMatching(/\S/),
    });
    expect(store.commit).not.toHaveBeenCalled();
    expect(engine.send).not.toHaveBeenCalled();
    expect(engine.request).not.toHaveBeenCalled();
    expect(skills.trySkill).not.toHaveBeenCalled();
  });

  it('returns failures from synchronous and asynchronous dependencies', async () => {
    const { engine, skills, call } = setup();
    engine.send.mockImplementation(() => {
      throw new Error('Engine unavailable');
    });
    skills.list.mockRejectedValue(new Error('Library unavailable'));
    expect(await call('transport', { action: 'play' })).toMatchObject({
      ok: false,
      text: expect.stringContaining('Engine unavailable'),
    });
    expect(await call('list_skills')).toMatchObject({
      ok: false,
      text: expect.stringContaining('Library unavailable'),
    });
  });
});
