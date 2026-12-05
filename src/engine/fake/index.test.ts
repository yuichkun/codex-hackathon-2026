// Exercise the public engine connection on a deterministic audio clock. Only the sound
// graph is replaced: notes still go through the real transport, planner windows and scheduler.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ENGINE_PROTOCOL, type EngineEvent, type Plan, type PlanTrack } from '../protocol.ts';
import { createFakeEngine } from './index.ts';

const sound = vi.hoisted(() => ({
  note: vi.fn(
    (trackId: string, pitch: number, velocity: number, startTime: number, endTime?: number) => ({
      trackId,
      pitch,
      velocity,
      startTime,
      endTime,
      ended: false,
      stop: vi.fn(),
    }),
  ),
  close: vi.fn(),
  resume: vi.fn(),
}));

vi.mock('./audio.ts', () => ({
  AudioGraph: class {
    note = sound.note;
    sync() {}
    automate() {}
    dispose() {}
    levels() {
      return { tracks: {}, master: -120 };
    }
  },
}));

function track(id: string, pitch: number, start = 0, length = 300): PlanTrack {
  return {
    id,
    instrument: null,
    effects: [],
    volumeDb: 0,
    pan: 0,
    mute: false,
    solo: false,
    notes: [{ start, length, pitch, velocity: 95 }],
    controllers: [],
    lines: [],
    audio: [],
  };
}

function makePlan(tracks: PlanTrack[]): Plan {
  return {
    version: 1,
    ppq: 100,
    tempoBpm: 60,
    meter: { numerator: 4, denominator: 4 },
    loop: { enabled: false, start: 0, length: 20 },
    tracks,
  };
}

let engine: ReturnType<typeof createFakeEngine>;
let events: EngineEvent[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.clearAllMocks();
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'suspended';
      sampleRate = 48000;
      get currentTime() {
        return Date.now() / 1000;
      }
      async resume() {
        sound.resume();
        this.state = 'running';
      }
      async close() {
        sound.close();
        this.state = 'closed';
      }
    },
  );
  events = [];
  engine = createFakeEngine();
  engine.on((event) => events.push(event));
});

afterEach(() => {
  engine.send({ cmd: 'quit' });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fake engine connection', () => {
  it('delivers ready first and answers each numbered query once with the matching id', async () => {
    const pending = Promise.all([
      engine.request({ cmd: 'listPlugins', id: 8 }),
      engine.request({ cmd: 'getParams', id: 12, slot: 'inst' }),
      engine.request({ cmd: 'getState', id: 9, slot: 'fx' }),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    const [plugins, params, state] = await pending;
    expect(engine.kind).toBe('fake');
    expect(events[0]).toMatchObject({ ev: 'ready', engine: 'fake', protocol: ENGINE_PROTOCOL });
    expect(plugins).toEqual({ ev: 'plugins', re: 8, plugins: [] });
    expect(params).toEqual({ ev: 'params', re: 12, slot: 'inst', params: [] });
    expect(state).toEqual({ ev: 'state', re: 9, slot: 'fx', state: '' });
    expect(events.filter((event) => 're' in event)).toHaveLength(3);
  });

  it('rejects an invalid render and reports exactly one error with its request id', async () => {
    const command = { cmd: 'render' as const, start: 0, length: -100, file: 'mix.wav', id: 7 };
    await expect(engine.request(command)).rejects.toThrow();
    const replies = events.filter((event) => 're' in event && event.re === command.id);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ ev: 'error', re: command.id });
  });

  it('reports each new plugin slot ready and keeps unchanged slots across plan edits', () => {
    const piano = track('piano', 60);
    piano.instrument = { slot: 'instrument', format: 'VST3', uid: 'i', params: {}, bypass: false };
    piano.effects = [{ slot: 'effect', format: 'AU', uid: 'fx', params: {}, bypass: false }];
    const plan = makePlan([piano]);
    engine.send({ cmd: 'setPlan', plan });
    const edit = structuredClone(plan);
    edit.version++;
    engine.send({ cmd: 'setPlan', plan: edit });
    const ready = events.filter((event) => event.ev === 'pluginStatus' && event.status === 'ready');
    expect(ready).toEqual([
      { ev: 'pluginStatus', slot: 'instrument', status: 'ready' },
      { ev: 'pluginStatus', slot: 'effect', status: 'ready' },
    ]);
  });

  it('schedules each loop onset once at the correct audio-clock interval', async () => {
    const plan = makePlan([track('pulse', 60, 0, 3)]);
    plan.loop.enabled = true;
    engine.send({ cmd: 'setPlan', plan });
    engine.send({ cmd: 'play' });
    await vi.advanceTimersByTimeAsync(450);
    const starts = sound.note.mock.results.map(({ value }) => value.startTime);
    expect(sound.resume).toHaveBeenCalled();
    expect(starts.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < starts.length; i++) {
      expect(starts[i]! - starts[i - 1]!).toBeCloseTo(0.2, 8);
    }
    const positions = events.filter((event) => event.ev === 'position' && event.playing);
    expect(positions.length).toBeGreaterThan(8);
  });

  it('keeps a held note through a replacement and ignores an older plan', async () => {
    const plan = makePlan([track('held', 60), track('answer', 65, 25)]);
    engine.send({ cmd: 'setPlan', plan });
    engine.send({ cmd: 'play' });
    await vi.advanceTimersByTimeAsync(40);
    const held = sound.note.mock.results.find(({ value }) => value.trackId === 'held')!.value;
    const replacement = structuredClone(plan);
    replacement.version = 2;
    replacement.tracks[1] = track('answer', 72, 25);
    engine.send({ cmd: 'setPlan', plan: replacement });
    engine.send({ cmd: 'setPlan', plan });
    await vi.advanceTimersByTimeAsync(280);
    expect(held.stop).not.toHaveBeenCalled();
    expect(sound.note.mock.calls.filter(([id]) => id === 'held')).toHaveLength(1);
    expect(
      sound.note.mock.calls.filter(([id]) => id === 'answer').map(([, pitch]) => pitch),
    ).toEqual([72]);
    expect(events.some((event) => event.ev === 'position' && !event.playing)).toBe(false);
  });

  it('keeps the note chased by a seek when a plan changes in the same audio block', async () => {
    const plan = makePlan([track('chord', 64, 0, 100), track('melody', 72, 90)]);
    engine.send({ cmd: 'setPlan', plan });
    engine.send({ cmd: 'play' });
    await vi.advanceTimersByTimeAsync(40);
    engine.send({ cmd: 'seek', ticks: 50 });
    const chased = sound.note.mock.results.at(-1)!.value;
    expect(chased.trackId).toBe('chord');

    const edit = structuredClone(plan);
    edit.version++;
    edit.tracks[1] = track('melody', 79, 90);
    engine.send({ cmd: 'setPlan', plan: edit });
    await vi.advanceTimersByTimeAsync(90);

    expect(chased.stop).not.toHaveBeenCalled();
    expect(sound.note.mock.calls.filter(([id]) => id === 'chord')).toHaveLength(2);
  });

  it('updates positions on seek and stop, then closes the audio context on quit', async () => {
    engine.send({ cmd: 'setPlan', plan: makePlan([track('held', 60)]) });
    engine.send({ cmd: 'play' });
    await vi.advanceTimersByTimeAsync(40);
    engine.send({ cmd: 'seek', ticks: 300 });
    expect(events).toContainEqual({ ev: 'position', ticks: 300, playing: true });
    const first = sound.note.mock.results[0]!.value;
    expect(first.stop).toHaveBeenCalled();
    engine.send({ cmd: 'stop' });
    expect(events).toContainEqual({ ev: 'position', ticks: 300, playing: false });
    const count = events.filter((event) => event.ev === 'position').length;
    await vi.advanceTimersByTimeAsync(200);
    expect(events.filter((event) => event.ev === 'position')).toHaveLength(count);
    engine.send({ cmd: 'quit' });
    await vi.advanceTimersByTimeAsync(0);
    expect(sound.close).toHaveBeenCalledTimes(1);
  });
});
