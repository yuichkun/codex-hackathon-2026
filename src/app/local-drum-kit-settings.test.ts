import { describe, expect, it } from 'vite-plus/test';
import { parseLocalDrumKitManifest } from './local-drum-kit-settings.ts';

const pad = {
  pitch: 36,
  file: '/private-test/pad.wav',
  offsetSec: 0.1,
  durationSec: 1,
  gainDb: -2,
};
const manifest = (...pads: unknown[]) => JSON.stringify({ version: 1, pads });

describe('the local drum kit manifest', () => {
  it('maps a local WAV and its trims without reading any files', () => {
    expect(parseLocalDrumKitManifest(manifest(pad))[36]).toEqual({
      file: pad.file,
      offsetSec: 0.1,
      durationSec: 1,
      gainDb: -2,
    });
  });
  it('rejects duplicate pitches, non-local audio and invalid trims before switching kits', () => {
    expect(() => parseLocalDrumKitManifest(manifest(pad, pad))).toThrow();
    for (const values of [
      { file: 'https://example.test/pad.wav' },
      { file: '/kits/../pad.wav' },
      { offsetSec: -1 },
      { durationSec: 0 },
      { pitch: 36.5 },
      { gainDb: 100 },
    ])
      expect(() => parseLocalDrumKitManifest(manifest({ ...pad, ...values }))).toThrow();
  });
});
