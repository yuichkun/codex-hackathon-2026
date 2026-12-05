// Exercise the shared scheduler at window, clip and loop boundaries without an audio device.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { PlanTrack } from '../protocol.ts';
import { measure, Samples, scheduleTrack } from './render.ts';

const track: PlanTrack = {
  id: 'keys',
  instrument: null,
  effects: [],
  volumeDb: 0,
  pan: 0,
  mute: false,
  solo: false,
  controllers: [],
  lines: [],
  notes: [
    { start: 0, length: 2, pitch: 48, velocity: 80 },
    { start: 1, length: 8, pitch: 60, velocity: 100 },
    { start: 2, length: 5, pitch: 64, velocity: 100 },
    { start: 4, length: 1, pitch: 67, velocity: 90 },
  ],
  audio: [
    { file: '/bass.wav', offsetSec: 0.5, gainDb: -6, start: 0, length: 16 },
    { file: '/keys.wav', offsetSec: 0, gainDb: 0, start: 4, length: 4 },
  ],
};

function mocks() {
  const voice = {
    trackId: track.id,
    startTime: 0,
    endTime: 1,
    ended: false,
    setEnd: vi.fn(),
    stop: vi.fn(),
  };
  const graph = {
    automate: vi.fn(),
    note: vi.fn(() => voice),
    sample: vi.fn(() => voice),
  };
  const buffer = { duration: 2 } as AudioBuffer;
  const samples = { get: vi.fn(() => buffer) };
  return { graph, samples, buffer };
}

afterEach(() => vi.unstubAllGlobals());

describe('scheduleTrack', () => {
  it('chases held notes and clips on seek with the correct offset and stops at the loop end', () => {
    const { graph, samples, buffer } = mocks();
    const voices = scheduleTrack(graph, samples, track, 2, 4, 10, 0.25, 5, true);
    expect(voices).toHaveLength(3);
    expect(graph.note.mock.calls).toEqual([
      ['keys', 60, 100, 10, 10.75],
      ['keys', 64, 100, 10, 10.75],
    ]);
    expect(graph.sample).toHaveBeenCalledWith('keys', buffer, 1, -6, 10, 0.75);
    expect(graph.automate).toHaveBeenCalledWith(track, 2, 4, 10, 0.25);
  });

  it('ordinary windows reserve onsets once and allow tails past the window', () => {
    const { graph, samples } = mocks();
    scheduleTrack(graph, samples, track, 2, 4, 10, 0.25, Infinity, false);
    scheduleTrack(graph, samples, track, 4, 6, 10.5, 0.25, Infinity, false);
    expect(graph.note.mock.calls).toEqual([
      ['keys', 64, 100, 10, 11.25],
      ['keys', 67, 90, 10.5, 10.75],
    ]);
    expect(graph.sample).toHaveBeenCalledTimes(1);
    expect(samples.get).toHaveBeenCalledWith('/keys.wav');
  });

  it('limits sample duration to decoded content when the clip extends beyond the file', () => {
    const { graph, samples, buffer } = mocks();
    scheduleTrack(graph, samples, track, 1, 2, 3, 0.25, Infinity, true);
    expect(graph.sample).toHaveBeenCalledWith('keys', buffer, 0.75, -6, 3, 1.25);
  });
});

describe('render measurements', () => {
  it('keeps a stereo peak and measures RMS across both channels including silence', () => {
    const { peakDb, rmsDb } = measure({
      numberOfChannels: 2,
      length: 2,
      getChannelData: (channel) => Float32Array.of(channel === 0 ? -1 : 0, 0),
    });
    expect(peakDb).toBe(0);
    expect(rmsDb).toBeCloseTo(-6.0206);
    expect(
      measure({ numberOfChannels: 1, length: 1, getChannelData: () => Float32Array.of(0) }),
    ).toEqual({ peakDb: -120, rmsDb: -120 });
  });
});

describe('sample cache', () => {
  it('shares concurrent fetches and decode, and retries after a failed fetch', async () => {
    const buffer = { duration: 1 } as AudioBuffer;
    const decodeAudioData = vi.fn(async () => buffer);
    const fetchAudio = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(new ArrayBuffer(8)));
    vi.stubGlobal('fetch', fetchAudio);
    const cache = new Samples({ sampleRate: 48000, decodeAudioData });

    const failed = cache.load('https://example.test/sample.wav');
    expect(cache.load('https://example.test/sample.wav')).toBe(failed);
    await expect(failed).rejects.toThrow('HTTP 404');
    expect(cache.get('https://example.test/sample.wav')).toBeUndefined();

    const successful = cache.load('https://example.test/sample.wav');
    expect(cache.load('https://example.test/sample.wav')).toBe(successful);
    expect(await successful).toBe(buffer);
    expect(cache.get('https://example.test/sample.wav')).toBe(buffer);
    expect(await cache.load('https://example.test/sample.wav')).toBe(buffer);
    expect(fetchAudio).toHaveBeenCalledTimes(2);
    expect(decodeAudioData).toHaveBeenCalledTimes(1);
  });
});
