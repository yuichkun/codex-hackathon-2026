// A storage path identifies imported bytes for Web Audio even when the page is served over HTTP.
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { readSampleBytes, registerStorageAudioPath } from './imported-audio.ts';

afterEach(() => vi.unstubAllGlobals());

it('reads immutable imported bytes without requesting their native path', async () => {
  const fetchAudio = vi.fn();
  vi.stubGlobal('fetch', fetchAudio);
  const path = '/library/projects/Piano/audio/take.wav';
  const blob = new Blob([Uint8Array.of(4, 5, 6)]);
  registerStorageAudioPath(path, blob);
  const first = new Uint8Array(await readSampleBytes(path));
  first.fill(0);
  expect(new Uint8Array(await readSampleBytes(path))).toEqual(Uint8Array.of(4, 5, 6));
  expect(fetchAudio).not.toHaveBeenCalled();
});

it('reports an unavailable storage recording without querying the web server', async () => {
  const fetchAudio = vi.fn();
  vi.stubGlobal('fetch', fetchAudio);
  const path = '/library/projects/Archive/audio/take.wav';
  registerStorageAudioPath(path);
  await expect(readSampleBytes(path)).rejects.toThrow('Import the audio again');
  expect(fetchAudio).not.toHaveBeenCalled();
});

it('loads web media without forwarding unresolved local paths to the server', async () => {
  const fetchAudio = vi.fn(async () => new Response(Uint8Array.of(7)));
  vi.stubGlobal('fetch', fetchAudio);
  vi.stubGlobal('location', new URL('https://example.test/editor/'));
  expect(new Uint8Array(await readSampleBytes('https://example.test/demo.wav'))).toEqual(
    Uint8Array.of(7),
  );
  await expect(readSampleBytes('/library/projects/Forgotten/audio/demo.wav')).rejects.toThrow(
    'project reference',
  );
  vi.stubGlobal('location', new URL('file:///app/index.html'));
  await expect(readSampleBytes('demo.wav')).rejects.toThrow('Import local audio');
  expect(fetchAudio).toHaveBeenCalledTimes(1);
});
