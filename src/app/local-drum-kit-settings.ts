// Read the owner's local installer manifest before passing sample references to the native engine.
import type { LocalDrumKit, LocalDrumSample } from './local-drum-kit.ts';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function localWavePath(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/') || !value.toLowerCase().endsWith('.wav'))
    return false;
  const parts = value.slice(1).split('/');
  return (
    Array.from(value).every((character) => character.charCodeAt(0) >= 32) &&
    parts.every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}

export function parseLocalDrumKitManifest(text: string): LocalDrumKit {
  const manifest: unknown = JSON.parse(text);
  if (
    !record(manifest) ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.pads) ||
    manifest.pads.length < 1 ||
    manifest.pads.length > 128
  )
    throw new Error('Choose a version 1 drum kit manifest with one or more pads.');

  const kit: Partial<Record<number, LocalDrumSample>> = {};
  for (const pad of manifest.pads) {
    if (!record(pad)) throw new Error('Invalid drum pad.');
    const { pitch, file, offsetSec, durationSec, gainDb } = pad;
    if (
      !finite(pitch) ||
      !Number.isInteger(pitch) ||
      pitch < 0 ||
      pitch > 127 ||
      !localWavePath(file) ||
      !finite(offsetSec) ||
      offsetSec < 0 ||
      !finite(durationSec) ||
      durationSec <= 0 ||
      durationSec > 300 ||
      !finite(gainDb) ||
      gainDb < -160 ||
      gainDb > 24
    )
      throw new Error('A drum pad has an invalid pitch, local WAV path, trim, or gain.');
    if (kit[pitch]) throw new Error(`MIDI note ${pitch} appears more than once.`);
    kit[pitch] = { file, offsetSec, durationSec, gainDb };
  }
  return kit;
}
