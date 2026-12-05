// Exercises the host's storage contract against a temporary library on disk.
// The tests reopen and move the library as another app session or Mac would.
import { mkdtemp, readFile, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { Samples } from '../engine/fake/render.ts';
import { CHANNELS } from './api.ts';
import type { HostContext } from './context.ts';
import { createElectronHost } from './electron-client.ts';
import { createStorage, register } from './storage.ts';

// A quarter second of mono PCM with an odd-sized, padded chunk before the sound data.
function wave(sample = 0): Buffer {
  const sampleRate = 8000;
  const dataSize = (sampleRate / 4) * 2;
  const bytes = Buffer.alloc(54 + dataSize);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('JUNK', 36);
  bytes.writeUInt32LE(1, 40);
  bytes.write('data', 46);
  bytes.writeUInt32LE(dataSize, 50);
  bytes.writeInt16LE(sample, 54);
  return bytes;
}

function electronPage(root: string, library: string) {
  const handle = vi.fn<HostContext['ipcMain']['handle']>();
  register({ ipcMain: { handle }, paths: { repo: root, library } });
  expect(handle).toHaveBeenCalledTimes(1);
  const [registeredChannel, dispatch] = handle.mock.calls[0]!;
  expect(registeredChannel).toBe(CHANNELS.storage);
  return createElectronHost({
    async invoke(channel, ...args) {
      expect(channel).toBe(registeredChannel);
      return dispatch({} as Parameters<typeof dispatch>[0], ...structuredClone(args));
    },
    send: vi.fn(),
    on: () => () => {},
  }).storage;
}

describe('project storage', () => {
  let root: string;
  let library: string;
  let storage: ReturnType<typeof createStorage>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'project-storage-'));
    library = join(root, 'library');
    storage = createStorage(library);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  });

  it('saves, lists, reopens and replaces the project on disk', async () => {
    expect(await storage.listProjects()).toEqual([]);
    expect(await storage.loadProject('Session')).toBeNull();
    await storage.saveProject('Session', demoProject);

    const reopened = createStorage(library);
    const projects = await reopened.listProjects();
    expect(projects.map((p) => p.name)).toEqual(['Session']);
    expect(projects[0]?.modifiedAt).toBeGreaterThan(0);
    expect(await reopened.loadProject('Session')).toEqual(demoProject);

    const revised = { ...demoProject, tempoBpm: 137 };
    await reopened.saveProject('Session', revised);
    const jsonFile = join(library, 'projects', 'Session', 'project.json');
    expect(JSON.parse(await readFile(jsonFile, 'utf8'))).toEqual(revised);
  });

  it('keeps a complete revision when two saves overlap', async () => {
    const revisions = [110, 120].map((tempoBpm) => ({ ...demoProject, tempoBpm }));
    await Promise.all(revisions.map((p) => storage.saveProject('Session', p)));
    expect(revisions).toContainEqual(await storage.loadProject('Session'));
  });

  it('rejects paths in project names, import names and engine file references', async () => {
    const file = { name: 'take.wav', bytes: wave() };
    for (const name of ['..', '../outside', 'nested/name', 'nested\\name']) {
      await expect(storage.saveProject(name, demoProject)).rejects.toThrow();
      await expect(storage.loadProject(name)).rejects.toThrow();
      await expect(storage.importAudio(name, file)).rejects.toThrow();
      await expect(storage.pathOf(name, 'audio/take.wav')).rejects.toThrow();
      await expect(storage.importAudio('Session', { ...file, name })).rejects.toThrow();
    }
    for (const filePath of ['../project.json', 'audio/../../outside.wav', join(root, 'file.wav')]) {
      await expect(storage.pathOf('Session', filePath)).rejects.toThrow();
    }
  });

  it('imports WAV bytes and retains the relative reference when the library moves', async () => {
    const bytes = wave();
    const ref = await storage.importAudio('Session', { name: 'take.wav', bytes });
    expect(ref.durationSec).toBeCloseTo(0.25);
    expect(ref.file).toMatch(/^audio\//);
    const moved = join(root, 'moved');
    await rename(library, moved);
    const filePath = await createStorage(moved).pathOf('Session', ref.file);
    expect(isAbsolute(filePath)).toBe(true);
    const storedPath = join(moved, 'projects', 'Session', ref.file);
    expect(await realpath(filePath)).toBe(await realpath(storedPath));
    expect(await readFile(filePath)).toEqual(bytes);
  });

  it('copies other audio formats with an unknown duration', async () => {
    const bytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53]);
    const ref = await storage.importAudio('Session', { name: 'take.ogg', bytes });
    expect(ref.durationSec).toBe(0);
    expect(await readFile(await storage.pathOf('Session', ref.file))).toEqual(Buffer.from(bytes));
  });

  it('preserves both recordings when simultaneous imports share a filename', async () => {
    const first = wave();
    const second = wave();
    second.writeInt16LE(1234, 54);
    const [take1, take2] = await Promise.all([
      storage.importAudio('Session', { name: 'take.wav', bytes: first }),
      storage.importAudio('Session', { name: 'take.wav', bytes: second }),
    ]);
    expect(take1.file).not.toBe(take2.file);
    expect(await readFile(await storage.pathOf('Session', take1.file))).toEqual(first);
    expect(await readFile(await storage.pathOf('Session', take2.file))).toEqual(second);
  });

  it('serves the Electron page through the registered storage channel', async () => {
    const page = electronPage(root, library);
    await page.saveProject('Session', demoProject);
    expect(await page.listProjects()).toMatchObject([{ name: 'Session' }]);
    expect(await page.loadProject('Session')).toEqual(demoProject);
    const ref = await page.importAudio('Session', { name: 'take.wav', bytes: wave() });
    expect(ref.durationSec).toBeCloseTo(0.25);
    expect(await readFile(await page.pathOf('Session', ref.file))).toEqual(wave());
  });

  it('matches each native path to its imported bytes for fake playback', async () => {
    const page = electronPage(root, library);
    const fetchAudio = vi.fn();
    vi.stubGlobal('fetch', fetchAudio);
    const decoded: Buffer[] = [];
    const decodeAudioData = vi.fn(async (bytes: ArrayBuffer) => {
      // Web Audio takes ownership of the input buffer.
      decoded.push(Buffer.from(structuredClone(bytes, { transfer: [bytes] })));
      return { duration: 0.25 } as AudioBuffer;
    });
    const context = { sampleRate: 8000, decodeAudioData };
    const cache = new Samples(context);
    const projects = ['First', 'First', 'Second'];
    const paths = await Promise.all(
      projects.map(async (project, index) => {
        const bytes = wave(index + 1);
        const importing = page.importAudio(project, { name: 'take.wav', bytes });
        bytes.fill(0);
        const ref = await importing;
        const file = await page.pathOf(project, ref.file);
        expect(isAbsolute(file)).toBe(true);
        expect(await readFile(file)).toEqual(wave(index + 1));
        return file;
      }),
    );
    expect(new Set(paths).size).toBe(3);
    for (const path of paths) await cache.load(path);
    // A second decoder must still receive intact bytes after the first one detached its input.
    await new Samples(context).load(paths[0]!);
    expect(decoded).toEqual([wave(1), wave(2), wave(3), wave(1)]);
    expect(fetchAudio).not.toHaveBeenCalled();
  });

  it('reopens a native file while reporting missing renderer bytes without a fetch', async () => {
    const ref = await storage.importAudio('Saved', { name: 'take.wav', bytes: wave() });
    const project = structuredClone(demoProject);
    project.tracks[0]!.regions.push({
      id: 'recorded-take',
      kind: 'audio',
      start: 0,
      length: 960,
      mute: false,
      source: { kind: 'manual' },
      offsetSec: 0,
      gainDb: 0,
      audio: ref,
    });
    await storage.saveProject('Saved', project);
    const page = electronPage(root, library);
    const loaded = await page.loadProject('Saved');
    expect(loaded).toEqual(project);
    const path = await page.pathOf('Saved', ref.file);
    expect(isAbsolute(path)).toBe(true);
    expect(await readFile(path)).toEqual(wave());
    const fetchAudio = vi.fn();
    vi.stubGlobal('fetch', fetchAudio);
    const decodeAudioData = vi.fn();
    const cache = new Samples({ sampleRate: 8000, decodeAudioData });
    await expect(cache.load(path)).rejects.toThrow();
    expect(cache.get(path)).toBeUndefined();
    expect(fetchAudio).not.toHaveBeenCalled();
    expect(decodeAudioData).not.toHaveBeenCalled();
  });
});
