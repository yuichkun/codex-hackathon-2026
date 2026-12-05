// Exercise audio imports through the browser host's public storage interface.
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { createBrowserHost } from './browser.ts';

beforeEach(() => {
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      async decodeAudioData(input: ArrayBuffer) {
        if (!input.byteLength) throw new Error('Invalid audio');
        return { duration: input.byteLength / 4 };
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

it('keeps the exact imported bytes and a stable engine URL for each project reference', async () => {
  const { storage } = createBrowserHost();
  const source = new Uint8Array([0, 11, 22, 0]);
  const pending = storage.importAudio('One', { name: 'My take.wav', bytes: source.subarray(1, 3) });
  source.fill(0);
  const ref = await pending;
  expect(ref).toEqual({ file: 'audio/My take.wav', durationSec: 0.5 });
  const url = await storage.pathOf('One', ref.file);
  try {
    expect(url.startsWith('blob:')).toBe(true);
    expect(await storage.pathOf('One', ref.file)).toBe(url);
    expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toEqual(
      new Uint8Array([11, 22]),
    );
    await expect(storage.pathOf('Two', ref.file)).rejects.toThrow();
    await expect(createBrowserHost().storage.pathOf('One', ref.file)).rejects.toThrow();
  } finally {
    URL.revokeObjectURL(url);
  }
});

it('preserves both takes on simultaneous imports, and lets another project use the original name', async () => {
  const { storage } = createBrowserHost();
  const record = (project: string, byte: number) =>
    storage.importAudio(project, { name: 'take.wav', bytes: new Uint8Array([byte]) });
  const [first, second, other] = await Promise.all([
    record('One', 1),
    record('One', 2),
    record('Two', 3),
  ]);
  expect(first.file).not.toBe(second.file);
  expect(other.file).toBe('audio/take.wav');
  const urls = await Promise.all([
    storage.pathOf('One', first.file),
    storage.pathOf('One', second.file),
    storage.pathOf('Two', other.file),
  ]);
  try {
    expect(
      await Promise.all(
        urls.map(async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer())[0]),
      ),
    ).toEqual([1, 2, 3]);
  } finally {
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
});

it('resolves only successful imports from the requested project', async () => {
  const { storage } = createBrowserHost();
  for (const file of [
    'file:///tmp/clip.wav',
    '/tmp/clip.wav',
    'C:\\Music\\clip.wav',
    '../clip.wav',
    'audio/missing.wav',
    'https://example.test/tone.wav',
    'project.json',
  ]) {
    await expect(storage.pathOf('Demo', file)).rejects.toThrow();
  }
  await expect(
    storage.importAudio('Demo', { name: 'empty.wav', bytes: new Uint8Array() }),
  ).rejects.toThrow();
  await expect(storage.pathOf('Demo', 'audio/empty.wav')).rejects.toThrow();
  await expect(
    storage.importAudio('Demo', { name: '../clip.wav', bytes: new Uint8Array([1]) }),
  ).rejects.toThrow();
});
