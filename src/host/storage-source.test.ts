// Synthetic source WAVs exercise the one-use render path and the exact audio sent to restyle.
// Tests operate only in a temporary library; no native engine or provider is started.
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  truncate,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import {
  createRenderSources,
  createStorage,
  maxRenderSourceBytes,
  prepareGeneratedAudio,
  renderedDuration,
} from './storage.ts';

function dummyRender() {
  // Four 24-bit stereo frames. Only the first two are selected; the others simulate engine tails.
  const wav = Buffer.alloc(84);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(48000 * 6, 28);
  wav.writeUInt16LE(6, 32);
  wav.writeUInt16LE(24, 34);
  wav.write('JUNK', 36);
  wav.writeUInt32LE(8, 40);
  wav.write('metadata', 44);
  wav.write('data', 52);
  wav.writeUInt32LE(24, 56);
  wav.fill(0x13, 60, 72);
  wav.fill(0x71, 72);
  return wav;
}

describe('host-issued render sources', () => {
  const project = 'Session';
  const owner = {};
  const seconds = 2 / 48000;
  let library: string;
  let sources: ReturnType<typeof createRenderSources>;
  let audio: string;

  beforeEach(async () => {
    library = await mkdtemp(join(tmpdir(), 'restyle-source-'));
    await createStorage(library).saveProject(project, demoProject);
    sources = createRenderSources(library, process.cwd());
    audio = join(library, 'projects', project, 'audio');
  });
  afterEach(async () => {
    await rm(library, { recursive: true, force: true });
  });

  it('uses the submitted source duration for a valid longer WAV and rejects invalid supplied durations', async () => {
    const save = await prepareGeneratedAudio(library, project);
    for (const invalid of [0, -1, NaN, Infinity, 60.01]) {
      await expect(save(dummyRender(), invalid)).rejects.toThrow('duration');
    }
    expect(await readdir(audio)).toEqual([]);
    const ref = await save(dummyRender(), seconds);
    expect(ref.file).toMatch(/\.wav$/);
    expect(ref.durationSec).toBe(seconds);
    expect((await save(dummyRender())).durationSec).toBe(4 / 48000);
  });

  it('revokes reads on timeout and cleans late output without disturbing the retry', async () => {
    const old = await sources.reserve(owner, project, seconds);
    await sources.discard(owner, project, old.source, true);
    await expect(sources.consume(owner, project, old.source)).rejects.toThrow('not issued');
    const retry = await sources.reserve(owner, project, seconds);
    try {
      await writeFile(retry.file, dummyRender());
      await sources.discard({}, project, old.source);
      await sources.discard(owner, 'Other', old.source);
      await writeFile(old.file, dummyRender());
      // A disconnect can lose the renderer acknowledgement. The directory watcher still reaps.
      await expect.poll(() => readdir(audio)).toEqual([retry.source.slice('audio/'.length)]);
      // Delivery of the late completion is idempotent, even with another pending grant.
      await Promise.all([
        sources.discard(owner, project, old.source),
        sources.discard(owner, project, old.source),
      ]);
      expect((await sources.consume(owner, project, retry.source)).length).toBe(56);
    } finally {
      await sources.discard(owner, project, old.source);
      await sources.discard(owner, project, retry.source);
    }
  });

  it('keeps late cleanup inside the original directory when a replacement has the same filename', async () => {
    const grant = await sources.reserve(owner, project, seconds);
    await sources.discard(owner, project, grant.source, true);
    try {
      const moved = audio + '-original';
      await rename(audio, moved);
      await mkdir(audio);
      await writeFile(grant.file, dummyRender());
      await writeFile(join(moved, grant.source.slice('audio/'.length)), dummyRender());
      await sources.discard(owner, project, grant.source);
      expect(await readdir(moved)).toEqual([]);
      expect(await readFile(grant.file)).toEqual(dummyRender());
    } finally {
      await sources.discard(owner, project, grant.source);
    }
  });

  it('serializes parking against immediate native settlement and caps retained workers', async () => {
    const pending = [];
    try {
      for (let i = 0; i < 4; i++) {
        const grant = await sources.reserve(owner, project, seconds);
        pending.push(grant);
        await sources.discard(owner, project, grant.source, true);
      }
      await expect(sources.reserve(owner, project, seconds)).rejects.toThrow('Four source renders');
      for (const grant of pending) await sources.discard(owner, project, grant.source);
      const late = await sources.reserve(owner, project, seconds);
      const parking = sources.discard(owner, project, late.source, true);
      // The native completion races the immediate worker acknowledgement.
      const closing = sources.discard(owner, project, late.source);
      await Promise.all([parking, closing]);
      expect(await readdir(audio)).toEqual([]);
    } finally {
      for (const grant of pending) await sources.discard(owner, project, grant.source);
    }
  });

  it('keeps unlink-only cleanup after an abandoned frame loses its source grant', async () => {
    vi.useFakeTimers();
    let source: string | undefined;
    try {
      const grant = await sources.reserve(owner, project, seconds);
      source = grant.source;
      await vi.advanceTimersByTimeAsync(300_001);
      await expect(sources.consume(owner, project, source)).rejects.toThrow('not issued');
      // Await the host-initiated parking, then simulate a queued write after expiry.
      await sources.discard(owner, project, source, true);
      vi.useRealTimers();
      await writeFile(grant.file, dummyRender());
      await expect.poll(() => readdir(audio)).toEqual([]);
    } finally {
      vi.useRealTimers();
      if (source) await sources.discard(owner, project, source);
    }
  });

  it('saves a complete tagged VBR Layer III stream with the submitted duration', async () => {
    const save = await prepareGeneratedAudio(library, project);
    // Two complete MPEG-1 Layer III frames at 44.1 kHz. The second changes bitrate and has padding.
    const first = Buffer.alloc(417);
    first.writeUInt32BE(0xfffb9000);
    const second = Buffer.alloc(523);
    second.writeUInt32BE(0xfffba200);
    const tag = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 3, 0, 0, 0]);
    const footer = Buffer.alloc(128);
    footer.write('TAG');
    const bytes = Buffer.concat([tag, first, second, footer]);
    const { file, source } = await sources.reserve(owner, project, seconds);
    await writeFile(file, dummyRender());
    const sent = await sources.consume(owner, project, source);
    const duration = renderedDuration(sent);
    expect(duration).toBe(seconds);
    const ref = await save(bytes, duration);
    expect(ref.file).toMatch(/^audio\/gen-.*\.mp3$/);
    expect(ref.durationSec).toBe(duration);
    expect(await readFile(join(library, 'projects', project, ref.file))).toEqual(bytes);
  });

  it('rejects non-MP3, partial frames, trailing junk and absent duration before writing', async () => {
    const save = await prepareGeneratedAudio(library, project);
    const frame = Buffer.alloc(417);
    frame.writeUInt32BE(0xfffb9000);
    const mp3 = Buffer.concat([frame, frame]);
    const layerTwo = Buffer.from(mp3);
    layerTwo[1] = 0xfd;
    for (const invalid of [
      Buffer.from('Not audio'),
      layerTwo,
      frame,
      mp3.subarray(0, -1),
      Buffer.concat([mp3, Buffer.from([0])]),
    ]) {
      await expect(save(invalid, seconds)).rejects.toThrow(/MP3/);
    }
    await expect(save(mp3)).rejects.toThrow(/MP3/);
    expect(await readdir(audio)).toEqual([]);
  });

  it('returns only the chosen frames, strips metadata, and removes the one-use source', async () => {
    const { file, source } = await sources.reserve(owner, project, seconds);
    expect(source).toMatch(/^audio\/src-[0-9a-f-]+\.wav$/);
    expect(file).toBe(join(library, 'projects', project, source));
    // Native JUCE replaces its destination when opening a render writer.
    await unlink(file);
    await writeFile(file, dummyRender());
    const sent = Buffer.from(await sources.consume(owner, project, source));
    expect(sent.length).toBe(56);
    expect(sent.readUInt32LE(4)).toBe(sent.length - 8);
    expect(sent.toString('latin1', 36, 40)).toBe('data');
    expect(sent.readUInt32LE(40)).toBe(12);
    expect(sent.subarray(44)).toEqual(Buffer.alloc(12, 0x13));
    expect(sent.includes(Buffer.from('metadata'))).toBe(false);
    expect(await readdir(audio)).toEqual([]);
    await expect(sources.consume(owner, project, source)).rejects.toThrow('not issued');
  });

  it('only lets the issuing frame consume or discard the exact authorized name', async () => {
    const { source } = await sources.reserve(owner, project, seconds);
    await expect(sources.reserve(owner, project, seconds)).rejects.toThrow('already');
    await expect(sources.consume({}, project, source)).rejects.toThrow('not issued');
    await expect(sources.consume(owner, 'Other', source)).rejects.toThrow('not issued');
    await expect(sources.consume(owner, project, 'audio/../project.json')).rejects.toThrow(
      'not issued',
    );
    await expect(sources.consume(owner, project, join(audio, 'arbitrary.wav'))).rejects.toThrow(
      'not issued',
    );
    await sources.discard({}, project, source);
    expect(await readdir(audio)).toHaveLength(1);
    await sources.discard(owner, project, source);
    await sources.discard(owner, project, source);
    expect(await readdir(audio)).toEqual([]);
  });

  it('rejects invalid duration and missing projects before creating render files', async () => {
    for (const duration of [-1, 0, NaN, Infinity, 60.01]) {
      await expect(sources.reserve(owner, project, duration)).rejects.toThrow();
    }
    await expect(sources.reserve(owner, 'Missing', seconds)).rejects.toThrow();
    expect(await readdir(join(library, 'projects'))).toEqual([project]);
    expect(await readdir(audio)).toEqual([]);
    await rm(audio, { recursive: true });
    await expect(sources.reserve(owner, project, seconds)).rejects.toThrow('Save the project');
    expect(await readdir(join(library, 'projects', project))).toEqual(['project.json']);
  });

  it.each(['symlink', 'hardlink'])(
    'rejects a substituted %s and preserves its target',
    async (kind) => {
      const { source, file } = await sources.reserve(owner, project, seconds);
      const other = join(library, 'unit-test-only.wav');
      const bytes = dummyRender();
      await writeFile(other, bytes);
      await unlink(file);
      if (kind === 'symlink') await symlink(other, file);
      else await link(other, file);
      await expect(sources.consume(owner, project, source)).rejects.toThrow('regular file');
      expect(await readFile(other)).toEqual(bytes);
      expect(await readdir(audio)).toEqual([]);
    },
  );

  it('cleans the staged WAV if the requested repaint exceeds the issued duration', async () => {
    const { source, file } = await sources.reserve(owner, project, seconds);
    await writeFile(file, dummyRender());
    await expect(sources.consume(owner, project, source, seconds * 2)).rejects.toThrow(
      'repaint range',
    );
    expect(await readdir(audio)).toEqual([]);
  });

  it('refuses a replaced audio directory and preserves the replacement file', async () => {
    const { source, file } = await sources.reserve(owner, project, seconds);
    await rename(audio, audio + '-previous');
    const replacement = join(library, 'unit-test-replacement');
    await mkdir(replacement);
    await symlink(replacement, audio);
    await writeFile(file, dummyRender());
    await expect(sources.consume(owner, project, source)).rejects.toThrow('symbolic links');
    // The helper removes its original staged entry through its pinned cwd. The replacement
    // directory may have the exact same name and bytes; neither are read or removed.
    expect(await readdir(audio + '-previous')).toEqual([]);
    expect(await readFile(file)).toEqual(dummyRender());
  });

  it('rejects oversized, truncated and too-short renders and clears each reservation', async () => {
    for (const kind of ['oversized', 'malformed', 'too short']) {
      const { file, source } = await sources.reserve(owner, project, 1);
      if (kind === 'oversized') await truncate(file, maxRenderSourceBytes + 1);
      else if (kind === 'malformed') await writeFile(file, dummyRender().subarray(0, 79));
      else await writeFile(file, dummyRender());
      await expect(sources.consume(owner, project, source)).rejects.toThrow();
      expect(await readdir(audio)).toEqual([]);
    }
  });
});
