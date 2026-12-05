// Exercise kit playback with synthetic notes and file references only.
import { describe, expect, it } from 'vite-plus/test';
import type { Plan, PlanTrack } from '../engine/protocol.ts';
import { withLocalDrumKit, type LocalDrumKit } from './local-drum-kit.ts';

const kit: LocalDrumKit = {
  36: { file: '/local/kick.wav', offsetSec: 0.01, durationSec: 0.25, gainDb: -3 },
  38: { file: '/local/snare.wav', offsetSec: 0, durationSec: 0.1, gainDb: -1 },
};

function fixture(): Plan {
  const drums: PlanTrack = {
    id: 'drums',
    instrument: { slot: 's1', format: 'AU', uid: 'mock-synth', params: {}, bypass: false },
    effects: [],
    volumeDb: -4,
    pan: 0.2,
    mute: false,
    solo: true,
    notes: [
      { start: 100, length: 5, pitch: 36, velocity: 127 },
      { start: 100, length: 20, pitch: 38, velocity: 64 },
      { start: 105, length: 5, pitch: 36, velocity: 96 },
      { start: 120, length: 50, pitch: 71, velocity: 75 },
    ],
    controllers: [{ at: 100, controller: 64, value: 0 }],
    lines: [{ target: { kind: 'pan' }, points: [{ at: 0, value: 0.2 }] }],
    audio: [{ file: '/local/existing.wav', start: 20, length: 350, offsetSec: 0, gainDb: -2 }],
  };
  return {
    version: 3,
    ppq: 480,
    tempoBpm: 120,
    meter: { numerator: 7, denominator: 8 },
    loop: { enabled: true, start: 90, length: 300 },
    tracks: [{ ...drums, id: 'keys' }, drums],
  };
}

describe('withLocalDrumKit', () => {
  it('replaces mapped notes only on the selected track and retains the original plan', () => {
    const plan = fixture();
    const original = structuredClone(plan);
    const result = withLocalDrumKit(plan, 'drums', kit);
    const drums = plan.tracks[1]!;
    const resolved = result.tracks[1]!;

    expect(plan).toEqual(original);
    expect(result.tracks[0]).toBe(plan.tracks[0]);
    expect(result.loop).toEqual(plan.loop);
    expect(resolved).toEqual({
      ...drums,
      notes: [drums.notes[3]],
      audio: [
        ...drums.audio,
        { file: '/local/kick.wav', start: 100, length: 240, offsetSec: 0.01, gainDb: -3 },
        {
          file: '/local/snare.wav',
          start: 100,
          length: 96,
          offsetSec: 0,
          gainDb: expect.closeTo(-6.9525, 3),
        },
        {
          file: '/local/kick.wav',
          start: 105,
          length: 240,
          offsetSec: 0.01,
          gainDb: expect.closeTo(-5.4307, 3),
        },
      ],
    });
    expect(withLocalDrumKit(result, 'drums', kit)).toBe(result);
  });

  it('keeps one-shot duration in seconds at another tempo; preserves unassigned tracks and pads', () => {
    const plan = { ...fixture(), tempoBpm: 60 };
    expect(withLocalDrumKit(plan, 'missing', kit)).toBe(plan);
    expect(withLocalDrumKit(plan, 'drums', {})).toBe(plan);
    const result = withLocalDrumKit(plan, 'drums', { 36: kit[36]! });
    expect(result.tracks[1]!.audio.slice(1).map((clip) => clip.length)).toEqual([120, 120]);
    expect(result.tracks[1]!.notes.map((note) => note.pitch)).toEqual([38, 71]);
  });

  it('keeps a silent mapped pad silent without passing a nonfinite gain to the engine', () => {
    const plan = fixture();
    const result = withLocalDrumKit(plan, 'drums', {
      36: { ...kit[36]!, gainDb: -Infinity },
    });
    expect(result.tracks[1]!.audio).toEqual(plan.tracks[1]!.audio);
    expect(result.tracks[1]!.notes.map((note) => note.pitch)).toEqual([38, 71]);
  });
});
