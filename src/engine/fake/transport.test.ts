// Record the native oscillator schedules produced by the transport and mixer together.
// The audio clock advances manually so scheduler boundaries are deterministic.
import { expect, it, vi } from 'vite-plus/test';
import type { Plan } from '../protocol.ts';
import { AudioGraph } from './audio.ts';
import { Samples } from './render.ts';
import { Transport } from './transport.ts';

function singleNotePlan(): Plan {
  return {
    version: 1,
    ppq: 960,
    tempoBpm: 120,
    meter: { numerator: 4, denominator: 4 },
    loop: { enabled: false, start: 0, length: 0 },
    tracks: [
      {
        id: 'held',
        instrument: null,
        effects: [],
        volumeDb: 0,
        pan: 0,
        mute: false,
        solo: false,
        notes: [{ start: 0, length: 960, pitch: 60, velocity: 96 }],
        controllers: [],
        lines: [],
        audio: [],
      },
    ],
  };
}

function playback(plan: Plan, sampleDuration?: number) {
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  const param = () => ({
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  });
  const source = () => ({
    ...node(),
    start: vi.fn<(at: number, offset?: number, duration?: number) => void>(),
    stop: vi.fn<(at: number) => void>(),
  });
  const createOscillator = vi.fn(() => ({
    ...source(),
    frequency: param(),
    setPeriodicWave: vi.fn(),
  }));
  const createBufferSource = vi.fn(() => ({ ...source(), onended: null as (() => void) | null }));
  const clock = {
    currentTime: 0,
    createGain: () => ({ ...node(), gain: param() }),
    createStereoPanner: () => ({ ...node(), pan: param() }),
    createChannelSplitter: node,
    createAnalyser: node,
    createPeriodicWave: vi.fn(),
    createOscillator,
    createBufferSource,
  };
  const context = clock as unknown as BaseAudioContext;
  const samples = new Samples(context);
  if (sampleDuration !== undefined) {
    vi.spyOn(samples, 'get').mockReturnValue({ duration: sampleDuration } as AudioBuffer);
  }
  const transport = new Transport(context, new AudioGraph(context), samples, (e) => {
    throw e;
  });
  transport.setPlan(plan);
  transport.play();
  function fillAt(time: number) {
    clock.currentTime = time;
    transport.fill();
  }
  function advanceTo(time: number) {
    while (clock.currentTime < time) {
      fillAt(Math.min(clock.currentTime + 1 / 30, time));
    }
  }
  return {
    clock,
    samples,
    transport,
    fillAt,
    advanceTo,
    oscillators: createOscillator.mock.results,
    bufferSources: createBufferSource.mock.results,
  };
}

it('sustains through the first loop entry and chases the note only on a real wrap', () => {
  const plan = singleNotePlan();
  plan.ppq = 100;
  plan.tempoBpm = 60;
  plan.loop = { enabled: true, start: 12, length: 100 };
  plan.tracks[0]!.notes[0]!.length = 50;
  const { advanceTo, oscillators } = playback(plan);

  advanceTo(0.5);
  expect(oscillators).toHaveLength(1);
  expect(oscillators[0]!.value.start).toHaveBeenCalledExactlyOnceWith(0);
  expect(oscillators[0]!.value.stop.mock.lastCall?.[0]).toBeCloseTo(0.5);

  advanceTo(1.13);
  expect(oscillators).toHaveLength(2);
  expect(oscillators[1]!.value.start.mock.lastCall?.[0]).toBeCloseTo(1.12);
  expect(oscillators[1]!.value.stop.mock.lastCall?.[0]).toBeCloseTo(1.5);
});

it.each([
  { tempoBpm: 60, end: 0.75 },
  { tempoBpm: 240, end: 0.375 },
])(
  'releases the same sounding oscillator at $end seconds after switching to $tempoBpm BPM',
  ({ tempoBpm, end }) => {
    const plan = singleNotePlan();
    const { transport, advanceTo, oscillators } = playback(plan);
    advanceTo(0.25);
    transport.setPlan({ ...plan, version: 2, tempoBpm });
    advanceTo(end);

    expect(oscillators).toHaveLength(1);
    expect(oscillators[0]!.value.start).toHaveBeenCalledExactlyOnceWith(0);
    expect(oscillators[0]!.value.stop.mock.lastCall?.[0]).toBeCloseTo(end, 8);
  },
);

it.each([
  { sampleDuration: 2, end: 0.75 },
  { sampleDuration: 0.875, end: 0.625 },
])(
  'retimes a sounding clip up to the end of its $sampleDuration-second buffer',
  ({ sampleDuration, end }) => {
    const plan = singleNotePlan();
    const track = plan.tracks[0]!;
    track.notes = [];
    track.audio = [{ file: '/pad.wav', start: 0, length: 960, offsetSec: 0.25, gainDb: 0 }];
    const { transport, advanceTo, bufferSources } = playback(plan, sampleDuration);
    advanceTo(0.25);
    transport.setPlan({ ...plan, version: 2, tempoBpm: 60 });
    advanceTo(end);

    expect(bufferSources).toHaveLength(1);
    const source = bufferSources[0]!.value;
    expect(source.start).toHaveBeenCalledExactlyOnceWith(0, 0.25);
    expect(source.stop.mock.lastCall?.[0]).toBeCloseTo(end, 8);
  },
);

it('leaves an exhausted clip silent when a faster tempo moves its score offset back into the file', () => {
  const plan = singleNotePlan();
  const track = plan.tracks[0]!;
  track.notes = [];
  track.audio = [{ file: '/short.wav', start: 0, length: 1920, offsetSec: 0, gainDb: 0 }];
  const { transport, advanceTo, bufferSources } = playback(plan, 0.2);
  advanceTo(0.2);
  expect(bufferSources).toHaveLength(1);
  const source = bufferSources[0]!.value;
  expect(source.stop.mock.lastCall?.[0]).toBeCloseTo(0.2);
  source.onended!();

  advanceTo(0.256);
  transport.setPlan({ ...structuredClone(plan), version: 2, tempoBpm: 240 });
  advanceTo(0.4);
  expect(bufferSources).toHaveLength(1);

  transport.seek(0);
  expect(bufferSources).toHaveLength(2);
  expect(bufferSources[1]!.value.start.mock.lastCall?.[1]).toBe(0);
});

it.each([false, true])(
  'keeps a held note when a future note is added (index shifted: %s)',
  (shift) => {
    const plan = singleNotePlan();
    plan.tracks[0]!.notes[0]!.length = 2880;
    const { transport, advanceTo, oscillators } = playback(plan);
    advanceTo(0.256);
    expect(oscillators).toHaveLength(1);
    const held = oscillators[0]!.value;

    const edit = structuredClone(plan);
    edit.version++;
    const notes = edit.tracks[0]!.notes;
    if (shift) notes.unshift({ start: 0, length: 24, pitch: 48, velocity: 90 });
    notes.push({ start: 2000, length: 120, pitch: 72, velocity: 80 });
    transport.setPlan(edit);
    advanceTo(1.1);

    expect(held.stop.mock.lastCall?.[0]).toBeCloseTo(1.5);
    expect(oscillators).toHaveLength(2);
    const added = oscillators[1]!.value;
    expect(added.start.mock.lastCall?.[0]).toBeCloseTo(2000 / 1920, 8);
    expect(added.frequency.setValueAtTime.mock.lastCall?.[0]).toBeCloseTo(523.25, 2);
  },
);

it('adds and removes one sounding unison occurrence when both slots reference the same note', () => {
  const plan = singleNotePlan();
  const { transport, advanceTo, oscillators } = playback(plan);
  advanceTo(0.1);
  const doubled = structuredClone(plan);
  doubled.version++;
  const notes = doubled.tracks[0]!.notes;
  notes.push(notes[0]!);
  transport.setPlan(doubled);

  expect(oscillators).toHaveLength(2);
  expect(oscillators[0]!.value.stop.mock.lastCall?.[0]).toBeCloseTo(0.5);
  expect(oscillators[1]!.value.start.mock.lastCall?.[0]).toBeCloseTo(0.1);
  advanceTo(0.2);
  transport.setPlan({ ...structuredClone(plan), version: 3 });
  advanceTo(0.4);

  expect(oscillators).toHaveLength(2);
  const stops = oscillators.map(({ value }) => value.stop.mock.lastCall![0]).sort((a, b) => a - b);
  expect(stops[0]).toBeCloseTo(0.2);
  expect(stops[1]).toBeCloseTo(0.5);
});

it('catches a missed note without replaying an exhausted buffer after a tempo edit', () => {
  const plan = singleNotePlan();
  const track = plan.tracks[0]!;
  track.notes = [{ start: 1320, length: 480, pitch: 60, velocity: 96 }];
  track.audio = [{ file: '/short.wav', start: 0, length: 1920, offsetSec: 0, gainDb: 0 }];
  const { transport, advanceTo, fillAt, oscillators, bufferSources } = playback(plan, 0.4);
  advanceTo(0.4);
  bufferSources[0]!.value.onended!();
  advanceTo(0.416);
  transport.setPlan({ ...structuredClone(plan), version: 2, tempoBpm: 240 });
  expect(oscillators).toHaveLength(0);

  // The new lookahead runs to 0.536; the note starts in the gap before the next callback.
  fillAt(0.57);
  expect(bufferSources).toHaveLength(1);
  expect(oscillators).toHaveLength(1);
  expect(oscillators[0]!.value.start.mock.lastCall?.[0]).toBeCloseTo(0.57);
});

it('catches a clip decoded after the lookahead expires and schedules its next onset once', async () => {
  const plan = singleNotePlan();
  plan.ppq = 100;
  plan.tempoBpm = 60;
  plan.tracks[0]!.notes = [];
  const { clock, samples, transport, fillAt, bufferSources } = playback(plan);
  let finish!: (buffer: AudioBuffer) => void;
  const decoded = new Promise<AudioBuffer>((resolve) => {
    finish = resolve;
  });
  vi.spyOn(samples, 'load').mockReturnValue(decoded);
  const edit = structuredClone(plan);
  edit.version++;
  const clip = { file: '/slow.wav', start: 0, length: 300, offsetSec: 0, gainDb: 0 };
  edit.tracks[0]!.audio = [clip, { ...clip, start: 30 }];
  transport.setPlan(edit);

  clock.currentTime = 0.25;
  const buffer = { duration: 3 } as AudioBuffer;
  vi.spyOn(samples, 'get').mockReturnValue(buffer);
  finish(buffer);
  await decoded;
  fillAt(0.25);
  fillAt(0.3);

  expect(bufferSources).toHaveLength(2);
  expect(bufferSources[0]!.value.start).toHaveBeenCalledExactlyOnceWith(0.25, 0.25);
  expect(bufferSources[1]!.value.start).toHaveBeenCalledExactlyOnceWith(0.3, 0);
});
