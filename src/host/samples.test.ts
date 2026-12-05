// A private temporary library supplies all audio, metadata and change events in these tests.
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createSampleLibrary } from './samples.ts';

// Two mono PCM frames at 8 kHz.
function waveFixture() {
  const bytes = Buffer.alloc(48);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(4, 40);
  return bytes;
}

// Two silent AIFF frames at 8 kHz, including the 80-bit sample rate in COMM.
function aiffFixture() {
  const bytes = Buffer.alloc(58);
  bytes.write('FORM');
  bytes.writeUInt32BE(bytes.length - 8, 4);
  bytes.write('AIFFCOMM', 8);
  bytes.writeUInt32BE(18, 16);
  bytes.writeUInt16BE(1, 20);
  bytes.writeUInt32BE(2, 22);
  bytes.writeUInt16BE(16, 26);
  bytes.writeUInt16BE(0x400b, 28);
  bytes.writeUInt32BE(0xfa000000, 30);
  bytes.write('SSND', 38);
  bytes.writeUInt32BE(12, 42);
  return bytes;
}

// An empty ID3v2 tag and two MPEG-2 Layer III frames at 24 kHz with different bitrates.
function mp3Fixture() {
  const tag = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
  const first = Buffer.alloc(192);
  first.set([0xff, 0xf3, 0x84, 0xc0]);
  const second = Buffer.alloc(240);
  second.set([0xff, 0xf3, 0x94, 0xc0]);
  return Buffer.concat([tag, first, second]);
}

describe('the sample library', () => {
  let fixture: string;
  let library: string;
  let samples: string;
  let catalog: ReturnType<typeof createSampleLibrary>;

  beforeEach(async () => {
    fixture = await realpath(await mkdtemp(join(tmpdir(), 'sample-library-')));
    library = join(fixture, 'library');
    await mkdir(library);
    samples = join(library, 'samples');
    catalog = createSampleLibrary(library);
  });

  afterEach(async () => {
    catalog.dispose();
    await rm(fixture, { recursive: true, force: true });
  });

  it('indexes nested files, fills metadata from their names, and applies sidecars', async () => {
    expect(await catalog.list()).toEqual([]);
    const drums = join(samples, 'drums');
    await mkdir(drums, { recursive: true });
    const file = 'loop_90bpm_Dm.wav';
    await writeFile(join(drums, file), Buffer.from('short fixture'));
    const [first] = await catalog.list();
    expect(first).toMatchObject({
      name: file,
      path: 'drums/' + file,
      bpm: 90,
      key: 'Dm',
      kind: 'drums',
    });
    expect(first!.tags).toContain('loop');
    const bytes = await catalog.bytes(first!.id);
    expect(Buffer.from(bytes).toString()).toBe('short fixture');
    expect(bytes.buffer.byteLength).toBe(bytes.byteLength);
    await writeFile(
      join(drums, 'loop_90bpm_Dm.json'),
      JSON.stringify({ bpm: 96, key: 'F', kind: 'loop', tags: ['brushed', 'swing'] }),
    );
    expect(await catalog.list()).toMatchObject([
      {
        id: first!.id,
        bpm: 96,
        key: 'F',
        kind: 'loop',
        tags: expect.arrayContaining(['brushed', 'swing']),
      },
    ]);
    await writeFile(join(drums, 'loop_90bpm_Dm.json'), '{');
    expect((await catalog.list())[0]).toMatchObject({ bpm: 90, key: 'Dm' });
    await rename(join(drums, file), join(drums, 'renamed.wav'));
    await expect(catalog.bytes(first!.id)).rejects.toThrow('unavailable');
    expect((await catalog.list())[0]?.id).not.toBe(first!.id);
  });

  it('reads the durations of generated WAV, AIFF and variable-bitrate MP3 files', async () => {
    await mkdir(samples);
    await writeFile(join(samples, 'tone.wav'), waveFixture());
    await writeFile(join(samples, 'bell.aiff'), aiffFixture());
    await writeFile(join(samples, 'hat.mp3'), mp3Fixture());
    const seconds = Object.fromEntries(
      (await catalog.list()).map((sample) => [sample.name, sample.seconds]),
    );
    expect(seconds['tone.wav']).toBeCloseTo(2 / 8000, 8);
    expect(seconds['bell.aiff']).toBeCloseTo(2 / 8000, 8);
    expect(seconds['hat.mp3']).toBeCloseTo((2 * 576) / 24000, 8);
  });

  it('skips aliases of fixture files, directories and metadata', async () => {
    const originals = join(samples, 'originals');
    await mkdir(originals, { recursive: true });
    await writeFile(join(originals, 'tone.wav'), Buffer.alloc(0));
    await writeFile(join(originals, 'notes.json'), JSON.stringify({ bpm: 135 }));
    await symlink('tone.wav', join(originals, 'alias.wav'));
    await symlink('originals', join(samples, 'alias-dir'));
    await symlink('notes.json', join(originals, 'tone.json'));
    const list = await catalog.list();
    expect(list.map(({ path }) => path)).toEqual(['originals/tone.wav']);
    expect(list[0]?.bpm).toBeUndefined();
    await expect(catalog.bytes('unknown-id')).rejects.toThrow('unavailable');
    await rename(originals, join(samples, 'moved'));
    await symlink('moved', originals);
    await expect(catalog.bytes(list[0]!.id)).rejects.toThrow('unavailable');
  });

  it('requires a fresh list after replacing a nested sample folder', async () => {
    const kit = join(samples, 'drums', 'kit');
    const oldKit = join(samples, 'drums', 'previous');
    const name = 'kick.wav';
    const original = waveFixture();
    original.writeInt16LE(1024, 44);
    const replacement = waveFixture();
    replacement.writeInt16LE(-1024, 44);
    await mkdir(kit, { recursive: true });
    await writeFile(join(kit, name), original);
    await writeFile(join(kit, 'snare.wav'), original);

    const listed = await catalog.list();
    expect(listed.map((item) => item.path)).toEqual(['drums/kit/kick.wav', 'drums/kit/snare.wav']);
    for (const item of listed) expect(Buffer.from(await catalog.bytes(item.id))).toEqual(original);

    await rename(kit, oldKit);
    await mkdir(kit);
    await writeFile(join(kit, name), replacement);
    // The snare itself is unchanged. Its containing directory was replaced.
    await rename(join(oldKit, 'snare.wav'), join(kit, 'snare.wav'));
    for (const item of listed) await expect(catalog.bytes(item.id)).rejects.toThrow();

    const refreshed = await catalog.list();
    const current = refreshed.find((item) => item.path === 'drums/kit/kick.wav');
    const previous = refreshed.find((item) => item.path === 'drums/previous/kick.wav');
    const snare = refreshed.find((item) => item.path === 'drums/kit/snare.wav');
    expect(Buffer.from(await catalog.bytes(snare!.id))).toEqual(original);
    expect(Buffer.from(await catalog.bytes(current!.id))).toEqual(replacement);
    expect(Buffer.from(await catalog.bytes(previous!.id))).toEqual(original);
  });

  it('does not adopt a replacement at the approved library name', async () => {
    await mkdir(samples);
    await writeFile(join(samples, 'first.wav'), waveFixture());
    const [first] = await catalog.list();
    expect(first?.name).toBe('first.wav');

    await rename(library, join(fixture, 'previous-library'));
    await mkdir(samples, { recursive: true });
    await writeFile(join(samples, 'replacement.wav'), waveFixture());
    await expect(catalog.bytes(first!.id)).rejects.toThrow();
    expect(await catalog.list()).toEqual([]);
  });

  it('notifies subscribers when files appear in a previously missing samples folder', async () => {
    const notify = vi.fn();
    const unsubscribe = catalog.onChange(notify);
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
    notify.mockClear();
    await mkdir(samples);
    await writeFile(join(samples, 'pluck.wav'), Buffer.alloc(0));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect((await catalog.list()).map(({ name }) => name)).toEqual(['pluck.wav']);
    unsubscribe();
  });
});
