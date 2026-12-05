// Exercise the page through its host and engine boundaries, including the plans sent
// after a piano-roll gesture and the transition away from an unresponsive native engine.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { PPQ } from '../core/schema.ts';
import {
  ENGINE_PROTOCOL,
  type EngineCommand,
  type EngineConnection,
  type EngineEvent,
  type Plan,
} from '../engine/protocol.ts';
import type { HostAi } from '../host/api.ts';
import { createBrowserHost } from '../host/browser.ts';
import { createAppState } from './app-state.ts';
import { releaseRestyleSource } from './render-restyle.ts';

function recordingEngine(kind: EngineConnection['kind']) {
  const commands: EngineCommand[] = [];
  const listeners = new Set<(event: EngineEvent) => void>();
  const connection: EngineConnection = {
    kind,
    send(command) {
      commands.push(command);
    },
    async request() {
      throw new Error('Unexpected engine request');
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  function emit(event: EngineEvent) {
    for (const listener of listeners) listener(event);
  }
  return {
    connection,
    commands,
    listenerCount: () => listeners.size,
    emit,
    ready: () =>
      emit({
        ev: 'ready',
        engine: kind,
        protocol: ENGINE_PROTOCOL,
        sampleRate: 48000,
        build: 'test',
      }),
    plans: () => commands.filter((command) => command.cmd === 'setPlan').map(({ plan }) => plan),
  };
}

async function recordNewTake() {
  const engine = recordingEngine('fake');
  const app = createAppState(createBrowserHost(), () => engine.connection);
  await app.loaded;
  app.selectRecordTrack('t2');
  const selection = { ...app.session.value.selection, range: { start: 0, length: 480 } };
  app.setSession({ selection });
  app.record(true);
  engine.emit({
    ev: 'midiIn',
    track: 't2',
    ticks: 0,
    message: { type: 'noteOn', pitch: 72, velocity: 96 },
  });
  app.stop();
  engine.emit({ ev: 'position', ticks: 480, playing: false });
  const take = app.focusedRegion.value!;
  expect(take.notes[0]?.pitch).toBe(72);
  return { app, selection, take };
}

function listeningEditor(host = createBrowserHost()) {
  const serveTools = vi.fn<HostAi['serveTools']>();
  const ai: HostAi = {
    serveTools,
    status: async () => ({ state: 'ready' }),
    onStatus: () => () => {},
    onEvent: () => () => {},
    send: vi.fn(),
    steer: vi.fn(),
    stop: vi.fn(),
    setModel: vi.fn(),
  };
  const engine = recordingEngine('fake');
  let planAtRender: Plan | undefined;
  const request = vi.spyOn(engine.connection, 'request').mockImplementation(async (command) => {
    planAtRender = engine.plans().at(-1);
    return { ev: 'rendered', re: command.id, file: '', peakDb: -22, rmsDb: -30, seconds: 1.2 };
  });
  const app = createAppState({ ...host, ai }, () => engine.connection);
  const [run] = serveTools.mock.calls[0]!;
  return { app, run, request, renderedPlan: () => planAtRender };
}

// Hold the real browser lookup until a test decides whether its clip still belongs to the song.
async function listenWithMissingClip() {
  const host = createBrowserHost();
  // Keep background skill generation from publishing an unrelated project during this race.
  vi.spyOn(host.skills, 'list').mockResolvedValue([]);
  const pathOf = host.storage.pathOf;
  let finishLookup!: () => void;
  const gate = new Promise<void>((resolve) => {
    finishLookup = resolve;
  });
  const lookup = vi.spyOn(host.storage, 'pathOf').mockImplementation(async (project, file) => {
    await gate;
    return pathOf(project, file);
  });
  const editor = listeningEditor(host);
  const { app, run } = editor;
  await app.loaded;
  const author = { kind: 'human' } as const;
  // This tempo hasn't reached the engine yet; rendering the old plan would measure the wrong song.
  app.commit({ author, ops: [{ op: 'setProject', tempoBpm: 93 }] });
  const file = 'audio/missing.wav';
  app.commit({
    author,
    ops: [{ op: 'addAudioRegion', track: 't1', start: 0, audio: { file, durationSec: 1 } }],
  });
  const listening = run({ name: 'listen', agent: 'codex', input: { start: 0, length: 2 } });
  expect(lookup).toHaveBeenCalledWith(app.project.value.name, file);
  expect(editor.request).not.toHaveBeenCalled();
  return { ...editor, listening, finishLookup };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) =>
    setTimeout(() => run(performance.now()), 16),
  );
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('app-state', () => {
  it('sends one plan per frame and restores the original pitch in one undo', async () => {
    const engine = recordingEngine('fake');
    const app = createAppState(createBrowserHost(), () => engine.connection);
    engine.ready();
    await app.loaded;
    // Start comparing after the fixture's Pulse region has reached the engine.
    await vi.waitFor(() =>
      expect(engine.plans().at(-1)?.tracks[1]?.notes.length).toBeGreaterThan(0),
    );
    const initialPlans = engine.plans();
    const initial = initialPlans.at(-1)!;
    expect(initial.tracks[0]!.notes[0]!.pitch).toBe(60);

    for (const pitch of [61, 65]) {
      app.commit({
        author: { kind: 'human' },
        gesture: 'drag-first-note',
        ops: [{ op: 'setNotes', region: 'r1', notes: [{ id: 'n1', pitch }] }],
      });
    }
    expect(engine.plans()).toHaveLength(initialPlans.length);
    await vi.advanceTimersByTimeAsync(16);
    const edited = engine.plans().at(-1)!;
    expect(engine.plans()).toHaveLength(initialPlans.length + 1);
    expect(edited.version).toBeGreaterThan(initial.version);
    expect(edited.tracks[0]!.notes[0]!.pitch).toBe(65);

    app.undo();
    await vi.advanceTimersByTimeAsync(16);
    const restored = engine.plans().at(-1)!;
    expect(restored.version).toBeGreaterThan(edited.version);
    expect(restored.tracks).toEqual(initial.tracks);
    app.redo();
    await vi.advanceTimersByTimeAsync(16);
    expect(engine.plans().at(-1)!.tracks).toEqual(edited.tracks);
    app.dispose();
  });

  it('renders a freshly added AI note when listen follows apply_ops in the same frame', async () => {
    const { app, run, request, renderedPlan } = listeningEditor();
    try {
      await app.loaded;
      const edit = await run({
        name: 'apply_ops',
        agent: 'codex',
        input: {
          label: 'Add bass',
          ops: [
            { op: 'addTrack', name: 'Bass' },
            {
              op: 'addNoteRegion',
              track: 't3',
              start: 0,
              length: 2,
              notes: [{ pitch: 'C2', start: 0, length: 1 }],
            },
          ],
        },
      });
      expect(edit.ok).toBe(true);
      const listen = await run({
        name: 'listen',
        agent: 'codex',
        input: { start: 0, length: 2, tracks: ['t3'] },
      });
      expect(listen.ok).toBe(true);
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({ cmd: 'render', tracks: ['t3'] }),
      );
      expect(renderedPlan()?.tracks.find((track) => track.id === 't3')?.notes).toMatchObject([
        { start: 0, length: PPQ, pitch: 36 },
      ]);
    } finally {
      app.dispose();
    }
  });

  it('waits for an in-flight audio path lookup before rendering the new clip', async () => {
    const host = createBrowserHost();
    let resolvePath!: (file: string) => void;
    const pendingPath = new Promise<string>((resolve) => {
      resolvePath = resolve;
    });
    const pathOf = vi.spyOn(host.storage, 'pathOf').mockReturnValue(pendingPath);
    const { app, run, request, renderedPlan } = listeningEditor(host);
    try {
      await app.loaded;
      const file = 'audio/bass.wav';
      const edit = await run({
        name: 'apply_ops',
        agent: 'codex',
        input: {
          label: 'Add audio',
          ops: [{ op: 'addAudioRegion', track: 't1', start: 0, audio: { file, durationSec: 1 } }],
        },
      });
      expect(edit.ok).toBe(true);
      await vi.advanceTimersByTimeAsync(16);
      expect(pathOf).toHaveBeenCalledWith(app.project.value.name, file);
      const listening = run({ name: 'listen', agent: 'codex', input: { start: 0, length: 2 } });
      await Promise.resolve();
      expect(request).not.toHaveBeenCalled();

      const absolutePath = '/library/bass.wav';
      resolvePath(absolutePath);
      expect((await listening).ok).toBe(true);
      expect(renderedPlan()?.tracks[0]?.audio).toMatchObject([{ file: absolutePath }]);
    } finally {
      app.dispose();
    }
  });

  it.each(['queued', 'sent'] as const)(
    'renders the restored song when Undo leaves a %s plan before a missing lookup finishes',
    async (replacement) => {
      const { app, listening, finishLookup, request, renderedPlan } = await listenWithMissingClip();
      try {
        expect(app.undo()).toBe(true);
        if (replacement === 'sent') await vi.advanceTimersByTimeAsync(16);
        finishLookup();
        const result = await listening;
        expect.soft(result.ok, result.text).toBe(true);
        expect.soft(app.error.value).toBeNull();
        expect(request).toHaveBeenCalledOnce();
        expect(renderedPlan()?.tempoBpm).toBe(93);
        expect(renderedPlan()?.tracks[0]?.audio).toEqual([]);
      } finally {
        app.dispose();
      }
    },
  );

  it('reports a missing clip that is still in the song and does not render', async () => {
    const { app, listening, finishLookup, request } = await listenWithMissingClip();
    try {
      finishLookup();
      const message = 'Audio is unavailable in this browser project: audio/missing.wav';
      expect(await listening).toMatchObject({ ok: false, text: expect.stringContaining(message) });
      expect(app.error.value).toBe(message);
      expect(request).not.toHaveBeenCalled();
    } finally {
      app.dispose();
    }
  });

  it('keeps a ready native engine and relays its position without recompiling', async () => {
    const engine = recordingEngine('native');
    const makeFake = vi.fn(() => recordingEngine('fake').connection);
    const app = createAppState({ ...createBrowserHost(), engine: engine.connection }, makeFake);
    await app.loaded;
    engine.ready();
    await vi.advanceTimersByTimeAsync(3001);
    const count = engine.plans().length;
    expect(count).toBeGreaterThan(0);
    app.seek(1440);
    app.play();
    expect(engine.commands).toContainEqual({ cmd: 'seek', ticks: 1440 });
    expect(engine.commands).toContainEqual({ cmd: 'play' });
    engine.emit({ ev: 'position', ticks: 1440, playing: true });
    expect(app.session.value).toMatchObject({ playhead: 1440, playing: true });
    await vi.advanceTimersByTimeAsync(16);
    expect(engine.plans()).toHaveLength(count);
    expect(makeFake).not.toHaveBeenCalled();
    app.dispose();
  });

  it.each(['timeout', 'error'] as const)(
    'switches to the stand-in on native %s',
    async (reason) => {
      const native = recordingEngine('native');
      const fake = recordingEngine('fake');
      const makeFake = vi.fn(() => fake.connection);
      const app = createAppState({ ...createBrowserHost(), engine: native.connection }, makeFake);
      await app.loaded;
      if (reason === 'timeout') {
        await vi.advanceTimersByTimeAsync(2999);
        expect(makeFake).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
      } else {
        native.emit({ ev: 'error', message: 'Native engine unavailable' });
      }
      expect(makeFake).toHaveBeenCalledOnce();
      fake.ready();
      await vi.advanceTimersByTimeAsync(16);
      expect(fake.plans().at(-1)!.tracks[0]!.notes[0]!.pitch).toBe(60);
      fake.emit({ ev: 'position', ticks: 480, playing: true });
      native.emit({ ev: 'position', ticks: 0, playing: false });
      expect(app.session.value).toMatchObject({ playhead: 480, playing: true });
      app.stop();
      expect(fake.commands).toContainEqual({ cmd: 'stop' });
      app.dispose();
    },
  );

  it('keeps only the last pass when looping is enabled during a recording', async () => {
    const engine = recordingEngine('fake');
    const app = createAppState(createBrowserHost(), () => engine.connection);
    await app.loaded;
    app.commit({
      author: { kind: 'human' },
      ops: [{ op: 'setProject', loop: { enabled: false, start: 240, length: 960 } }],
    });
    await vi.advanceTimersByTimeAsync(16);
    app.selectRecordTrack('t1');
    app.record(true);
    engine.emit({
      ev: 'midiIn',
      track: 't1',
      ticks: 600,
      message: { type: 'noteOn', pitch: 90, velocity: 100 },
    });

    app.commit({ author: { kind: 'human' }, ops: [{ op: 'setProject', loop: { enabled: true } }] });
    await vi.advanceTimersByTimeAsync(16);
    engine.emit({ ev: 'position', ticks: 1190, playing: true });
    engine.emit({ ev: 'position', ticks: 245, playing: true });
    engine.emit({
      ev: 'midiIn',
      track: 't1',
      ticks: 260,
      message: { type: 'noteOn', pitch: 91, velocity: 96 },
    });
    app.stop();
    engine.emit({ ev: 'position', ticks: 360, playing: false });
    await vi.advanceTimersByTimeAsync(16);

    const notes = engine.plans().at(-1)!.tracks[0]!.notes;
    expect(notes.some((note) => note.pitch === 90)).toBe(false);
    expect(notes).toContainEqual({ pitch: 91, velocity: 96, start: 260, length: 100 });
    app.dispose();
  });

  it('auditions piano keys on the track that owns the focused region', async () => {
    const engine = recordingEngine('fake');
    const app = createAppState(createBrowserHost(), () => engine.connection);
    engine.ready();
    await app.loaded;
    app.setSession({ focusedRegion: 'r2' });
    app.audition({ pitch: 39, velocity: 92, on: true });
    app.audition({ pitch: 39, velocity: 92, on: false });
    expect(engine.commands).toContainEqual({ cmd: 'noteOn', track: 't2', pitch: 39, velocity: 92 });
    expect(engine.commands).toContainEqual({ cmd: 'noteOff', track: 't2', pitch: 39 });
    app.dispose();
  });

  it('returns to the previous piano roll when undo removes the focused take', async () => {
    const { app, selection } = await recordNewTake();
    expect(app.undo()).toBe(true);
    expect(app.focusedRegion.value?.id).toBe('r2');
    expect(app.session.value.selection).toEqual(selection);
    expect(app.session.value.playhead).toBe(480);

    expect(app.redo()).toBe(true);
    app.selectRecordTrack('t1');
    expect(app.undo()).toBe(true);
    expect(app.focusedRegion.value?.id).toBe('r1');
    expect(app.session.value.selection.regions).toEqual(['r1']);
    app.dispose();
  });

  it.each(['take', 'existing part'])(
    'keeps the selected score parts on recording undo with focus on the %s',
    async (focus) => {
      const { app, take } = await recordNewTake();
      app.toggleScorePart('r1');
      if (focus === 'existing part') {
        app.toggleScorePart(take.id);
        app.toggleScorePart(take.id);
      }
      expect(app.focusedRegion.value?.id).toBe(focus === 'take' ? take.id : 'r1');
      expect(app.scoreRegions.value.map((region) => region.id)).toEqual(['r1', take.id]);

      expect(app.undo()).toBe(true);
      expect(app.focusedRegion.value?.id).toBe('r1');
      expect(app.session.value.selection).toMatchObject({ tracks: ['t1'], regions: ['r1'] });
      expect(app.scoreRegions.value.map((region) => region.id)).toEqual(['r1']);
      expect(app.session.value.armedTrack).toBe('t2');
      app.dispose();
    },
  );

  it('opens a saved song and writes later edits back through the host', async () => {
    const host = createBrowserHost();
    const saved = { ...demoProject, name: 'Encore', tempoBpm: 110 };
    const folder = 'Live set';
    await host.storage.saveProject(folder, saved);
    const engine = recordingEngine('fake');
    const app = createAppState(host, () => engine.connection);
    engine.ready();
    await app.loaded;
    expect(app.project.value).toEqual(saved);
    expect(app.projectFolder).toBe(folder);
    app.commit({ author: { kind: 'human' }, ops: [{ op: 'setProject', tempoBpm: 120 }] });
    await app.save();
    expect(await host.storage.loadProject(folder)).toMatchObject({ tempoBpm: 120 });
    app.dispose();
  });
});

describe('selected region export', () => {
  const destination = '/test/audio/src-reserved.wav';

  async function sourceEditor(options: { audio?: boolean; plugin?: boolean } = {}) {
    const host = createBrowserHost();
    vi.spyOn(host.skills, 'list').mockResolvedValue([]);
    const project = structuredClone(demoProject);
    const track = project.tracks[0]!;
    const phrase = track.regions[0]!;
    phrase.start = PPQ;
    phrase.length = PPQ * 4;
    // Both an overlapping audio clip and a MIDI phrase occupy the selected track.
    track.regions.push({
      kind: 'audio',
      id: 'r10',
      name: 'Other audio',
      start: PPQ,
      length: 2 * PPQ,
      mute: false,
      source: { kind: 'manual' },
      audio: { file: 'audio/other.wav', durationSec: 3 },
      offsetSec: 0.5,
      gainDb: -3,
    });
    if (options.plugin) {
      track.instrument = {
        id: 's1',
        plugin: { format: 'VST3', uid: 'mock', name: 'Mock' },
        bypass: false,
        params: {},
      };
      track.lines.push({
        target: { kind: 'param', slot: 's1', param: 'tone' },
        points: [{ at: 0, value: 0.3 }],
      });
    }
    await host.storage.saveProject('Saved folder', project);
    const pathOf = vi
      .spyOn(host.storage, 'pathOf')
      .mockImplementation(async (folder, file) => '/test/' + folder + '/' + file);
    const native = recordingEngine('native');
    const app = createAppState({ ...host, engine: native.connection });
    native.ready();
    await app.loaded;
    const region = options.audio ? 'r10' : phrase.id;
    app.setSession({
      selection: { ...app.session.value.selection, regions: [region], tracks: [track.id] },
    });
    const requests = vi.spyOn(native.connection, 'request').mockImplementation(async (command) => {
      if (command.cmd === 'getState')
        return { ev: 'state', re: command.id, slot: command.slot, state: 'bW9jaw==' };
      if (command.cmd !== 'render') throw new Error('Unexpected command');
      return {
        ev: 'rendered',
        re: command.id,
        file: command.file,
        seconds: 4,
        peakDb: -10,
        rmsDb: -20,
      };
    });
    const send = native.connection.send;
    native.connection.send = (cmd) => {
      send(cmd);
      if (cmd.cmd === 'render') {
        // Deliver the synthetic native terminal event on the same bus as a real export.
        void requests(cmd).then(native.emit, (error) =>
          native.emit({
            ev: 'error',
            re: cmd.id,
            message: String(error),
          }),
        );
      }
    };
    return { app, region, native, requests, pathOf };
  }

  it('renders only selected MIDI with a fresh voice while the overlapping audio and live MIDI stay on the original track', async () => {
    const { app, region, native, requests } = await sourceEditor();
    try {
      const project = app.store.project;
      const history = app.store.history;
      await app.renderRestyleSource(project, region, destination);
      const [staged, restored] = native.plans().slice(-2);
      const copy = staged!.tracks.at(-1)!;
      expect(copy.id).not.toBe('t1');
      expect(copy.notes.length).toBeGreaterThan(0);
      expect(copy.audio).toEqual([]);
      expect(requests).toHaveBeenCalledExactlyOnceWith({
        cmd: 'render',
        id: expect.any(Number),
        start: PPQ,
        length: PPQ * 4,
        tracks: [copy.id],
        file: destination,
      });
      expect(staged!.tracks.slice(0, -1)).toEqual(restored!.tracks);
      expect(app.store.session.armedTrack).toBe('t1');
      expect(app.store.project).toBe(project);
      expect(app.store.history).toEqual(history);
    } finally {
      app.dispose();
    }
  });

  it('starts a crossing note at the render boundary and omits a note that ended there', async () => {
    const { app, region, native } = await sourceEditor();
    try {
      const edited = app.commit({
        author: { kind: 'human' },
        ops: [
          {
            op: 'replaceNotes',
            region,
            notes: [
              {
                pitch: 60,
                start: 0,
                startOffset: -40,
                length: 100,
                lengthOffset: -10,
                velocity: 70,
              },
              { pitch: 67, start: 0, startOffset: -40, length: 40, velocity: 80 },
              { pitch: 72, start: 10, length: 30, velocity: 90 },
            ],
          },
        ],
      });
      expect(edited.ok).toBe(true);
      await app.renderRestyleSource(app.store.project, region, destination);
      const [staged, restored] = native.plans().slice(-2);
      expect(staged!.tracks.at(-1)!.notes).toEqual([
        { pitch: 60, start: PPQ, length: 50, velocity: 70 },
        { pitch: 72, start: PPQ + 10, length: 30, velocity: 90 },
      ]);
      expect(restored!.tracks[0]!.notes).toHaveLength(3);
      expect(restored!.tracks[0]!.notes[0]).toMatchObject({ start: PPQ - 40, length: 90 });
    } finally {
      app.dispose();
    }
  });

  it('renders selected audio with its real saved folder, offset and gain, omitting neighboring MIDI and its instrument', async () => {
    const { app, region, native, requests, pathOf } = await sourceEditor({
      audio: true,
      plugin: true,
    });
    try {
      await app.renderRestyleSource(app.store.project, region, destination);
      const copy = native.plans().at(-2)!.tracks.at(-1)!;
      expect(copy.notes).toEqual([]);
      expect(copy.controllers).toEqual([]);
      expect(copy.instrument).toBeNull();
      expect(copy.audio).toEqual([
        {
          file: '/test/Saved folder/audio/other.wav',
          offsetSec: 0.5,
          gainDb: -3,
          start: PPQ,
          length: 2 * PPQ,
        },
      ]);
      expect(pathOf).toHaveBeenCalledWith('Saved folder', 'audio/other.wav');
      expect(requests).toHaveBeenCalledTimes(1);
    } finally {
      app.dispose();
    }
  });

  it('warms a fresh plugin from the selected track state and remaps its automation without changing history', async () => {
    const { app, region, native } = await sourceEditor({ plugin: true });
    try {
      const snapshot = app.store.project;
      const rendering = app.renderRestyleSource(snapshot, region, destination);
      await vi.waitFor(() => expect(native.plans().at(-1)?.tracks.length).toBe(3));
      const warm = native.plans().at(-1)!.tracks.at(-1)!;
      expect(warm).toMatchObject({
        mute: true,
        notes: [],
        audio: [],
        lines: [],
        instrument: { state: 'bW9jaw==' },
      });
      expect(warm.instrument!.slot).not.toBe('s1');
      native.emit({ ev: 'pluginStatus', slot: warm.instrument!.slot, status: 'ready' });
      await rendering;
      const exported = native.plans().at(-2)!.tracks.at(-1)!;
      expect(exported.lines.at(-1)!.target).toMatchObject({ slot: warm.instrument!.slot });
      expect(snapshot.tracks[0]!.lines.at(-1)!.target).toMatchObject({ slot: 's1' });
      expect(app.store.project).toBe(snapshot);
      expect(app.store.history).toHaveLength(0);
    } finally {
      app.dispose();
    }
  });

  it('restores the arrangement on plugin timeout and does not render a different sound', async () => {
    const { app, region, native, requests } = await sourceEditor({ plugin: true });
    try {
      const pending = expect(
        app.renderRestyleSource(app.store.project, region, destination),
      ).rejects.toThrow('plugins did not become ready');
      await vi.advanceTimersByTimeAsync(16_000);
      await pending;
      expect(native.plans().at(-1)!.tracks).toHaveLength(2);
      expect(requests.mock.calls.map(([cmd]) => cmd.cmd)).toEqual(['getState']);
    } finally {
      app.dispose();
    }
  });

  it('times out a stalled native render, restores its plan and ignores a late reply during retry', async () => {
    const { app, region, native, requests } = await sourceEditor();
    try {
      const original = app.store.project;
      let finishFirst!: () => void;
      let finishRetry!: () => void;
      const defer = (save: (finish: () => void) => void) => {
        requests.mockImplementationOnce(
          (cmd) =>
            new Promise((resolve) => {
              if (cmd.cmd !== 'render') throw new Error('Expected a source render');
              save(() =>
                resolve({
                  ev: 'rendered',
                  re: cmd.id,
                  file: cmd.file,
                  seconds: 4,
                  peakDb: -5,
                  rmsDb: -10,
                }),
              );
            }),
        );
      };
      defer((finish) => {
        finishFirst = finish;
      });
      const failure = app
        .renderRestyleSource(original, region, destination)
        .catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(90_000);
      const reason = await failure;
      expect(reason).toBeInstanceOf(Error);
      expect((reason as Error).message).toMatch(/timed out/);
      // Simulate a slow parking acknowledgement arriving after the native writer finishes.
      let parked!: () => void;
      const discardSource = vi.fn(async (_project: string, _source: string, pending?: boolean) => {
        if (pending)
          await new Promise<void>((resolve) => {
            parked = resolve;
          });
      });
      const release = releaseRestyleSource(
        { discardSource },
        'Saved folder',
        'audio/src-first.wav',
        reason,
      );
      expect(discardSource.mock.calls).toEqual([['Saved folder', 'audio/src-first.wav', true]]);
      expect(native.plans().at(-1)!.tracks).toHaveLength(2);
      defer((finish) => {
        finishRetry = finish;
      });
      const retry = app.renderRestyleSource(original, region, '/test/audio/src-retry.wav');
      await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
      expect(requests.mock.calls[0]![0].id).not.toBe(requests.mock.calls[1]![0].id);
      native.emit({
        ev: 'rendered',
        re: requests.mock.calls[1]![0].id,
        file: destination,
        seconds: 4,
        peakDb: -5,
        rmsDb: -10,
      });
      finishFirst();
      await expect(app.renderRestyleSource(original, region, destination)).rejects.toThrow(
        'already being rendered',
      );
      expect(discardSource).toHaveBeenCalledTimes(1);
      parked();
      await release;
      await vi.waitFor(() =>
        expect(discardSource.mock.calls).toEqual([
          ['Saved folder', 'audio/src-first.wav', true],
          ['Saved folder', 'audio/src-first.wav'],
        ]),
      );
      finishRetry();
      await retry;
      expect(app.store.project).toBe(original);
      expect(app.store.history).toHaveLength(0);
    } finally {
      app.dispose();
    }
  });

  it('detaches a lost native reply after its grace without releasing the host cleanup watcher', async () => {
    const { app, region, native, requests } = await sourceEditor();
    try {
      const baseline = native.listenerCount();
      requests.mockImplementationOnce(() => new Promise(() => {}));
      const failure = app
        .renderRestyleSource(app.store.project, region, destination)
        .catch((reason: unknown) => reason);
      await vi.advanceTimersByTimeAsync(90_000);
      const discardSource = vi.fn(async () => {});
      await releaseRestyleSource(
        { discardSource },
        'Saved folder',
        'audio/src-lost.wav',
        await failure,
      );
      expect(native.listenerCount()).toBe(baseline + 1);
      await vi.advanceTimersByTimeAsync(300_001);
      expect(native.listenerCount()).toBe(baseline);
      expect(discardSource.mock.calls).toEqual([['Saved folder', 'audio/src-lost.wav', true]]);
    } finally {
      app.dispose();
    }
  });

  it('times out stalled plugin capture and never renders its late state', async () => {
    const { app, region, native, requests } = await sourceEditor({ plugin: true });
    try {
      const original = app.store.project;
      let finishCapture!: () => void;
      requests.mockImplementationOnce(
        (cmd) =>
          new Promise((resolve) => {
            if (cmd.cmd !== 'getState') throw new Error('Expected plugin state capture');
            finishCapture = () =>
              resolve({ ev: 'state', re: cmd.id, state: 'bW9jaw==', slot: cmd.slot });
          }),
      );
      const failure = expect(
        app.renderRestyleSource(original, region, destination),
      ).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(90_000);
      await failure;
      const retry = app.renderRestyleSource(original, region, '/test/audio/src-retry.wav');
      await vi.waitFor(() => expect(native.plans().at(-1)!.tracks).toHaveLength(3));
      finishCapture();
      const slot = native.plans().at(-1)!.tracks.at(-1)!.instrument!.slot;
      native.emit({ ev: 'pluginStatus', slot, status: 'ready' });
      await retry;
      expect(requests.mock.calls.map(([cmd]) => cmd.cmd)).toEqual([
        'getState',
        'getState',
        'render',
      ]);
      expect(app.store.project).toBe(original);
      expect(app.store.history).toHaveLength(0);
    } finally {
      app.dispose();
    }
  });

  it('rejects the browser fallback and a changed selection before issuing render', async () => {
    const browser = createAppState(createBrowserHost(), () => recordingEngine('fake').connection);
    try {
      await expect(
        browser.renderRestyleSource(browser.store.project, 'r1', destination),
      ).rejects.toThrow('native Mac');
    } finally {
      browser.dispose();
    }
    const { app, requests } = await sourceEditor();
    try {
      await expect(app.renderRestyleSource(app.store.project, 'r10', destination)).rejects.toThrow(
        'selected region changed',
      );
      expect(requests).not.toHaveBeenCalled();
    } finally {
      app.dispose();
    }
  });
});
