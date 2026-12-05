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
  const createBufferSource = vi.fn(source);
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
  function advanceTo(time: number) {
    while (clock.currentTime < time) {
      clock.currentTime = Math.min(clock.currentTime + 1 / 30, time);
      transport.fill();
    }
  }
  return {
    transport,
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
