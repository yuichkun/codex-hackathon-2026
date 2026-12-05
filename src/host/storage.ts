// The Electron host stores each song as a portable project.json and relative audio files.
// The filesystem implementation also runs without Electron, against a caller-supplied library.
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { WebContents } from 'electron';
import type { AudioRef, Project } from '../core/schema.ts';
import { CHANNELS, type HostStorage } from './api.ts';
import type { HostContext } from './context.ts';

function safeName(name: string): boolean {
  return (
    typeof name === 'string' &&
    /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} ._-]*$/u.test(name) &&
    !name.includes('..') &&
    name.trimEnd() === name
  );
}

// Check every component below the trusted library, including symlinks in an imported folder.
async function projectPath(root: string, ...parts: string[]): Promise<string> {
  let path = root;
  for (const part of parts) {
    if (!safeName(part)) throw new Error('Invalid project or file name');
    path = join(path, part);
    if ((await fileInfo(path))?.isSymbolicLink()) {
      throw new Error('Project paths cannot contain symbolic links');
    }
  }
  return path;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function fileInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

// Publish complete files only. Audio names already referenced by regions must keep their bytes.
async function storeFile(path: string, data: string | Uint8Array, preserveExisting = false) {
  const folder = dirname(path);
  const temp = join(folder, `.${randomUUID()}.tmp`);
  await mkdir(folder, { recursive: true });
  try {
    await writeFile(temp, data, { flag: 'wx' });
    if (preserveExisting) {
      try {
        await link(temp, path);
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error;
        path = join(folder, `${randomUUID()}${extname(path)}`);
        await link(temp, path);
      }
    } else {
      await rename(temp, path);
    }
    return path;
  } finally {
    await rm(temp, { force: true });
  }
}

// Generated audio must carry PCM or IEEE floating-point samples, including the corresponding
// extensible WAVE subformats. Its advertised container and valid bit counts must agree.
function generatedWaveFormat(chunk: Buffer): number {
  let tag = chunk.readUInt16LE(0);
  const bits = chunk.readUInt16LE(14);
  let validBits = bits;
  if (tag === 0xfffe) {
    if (chunk.length < 40) return 0;
    const extra = chunk.readUInt16LE(16);
    if (extra < 22 || extra + 18 > chunk.length) return 0;
    if (chunk.toString('hex', 28, 40) !== '00001000800000aa00389b71') return 0;
    tag = chunk.readUInt32LE(24);
    validBits = chunk.readUInt16LE(18);
  }
  if (tag === 1 && [8, 16, 24, 32].includes(bits) && validBits > 0 && validBits <= bits) return tag;
  if (tag === 3 && (bits === 32 || bits === 64) && validBits === bits) return tag;
  return 0;
}

// Other formats (and incomplete WAVE headers) have unknown duration until decoded.
function waveInfo(bytes: Uint8Array, generated: boolean) {
  const wav = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE')
    return undefined;
  const end = 8 + wav.readUInt32LE(4);
  if (end > wav.length) return undefined;
  let format = 0;
  let channels = 0;
  let frameBytes = 0;
  let sampleBits = 0;
  let bytesPerSecond = 0;
  let sampleRate = 0;
  let frames = 0;
  let dataBytes = 0;
  let dataStart = 0;
  let chunks = 0;
  for (let offset = 12; offset < end;) {
    if (generated && ++chunks > 4096) return undefined;
    if (offset + 8 > end) return undefined;
    const id = wav.toString('latin1', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > end) return undefined;
    if (id === 'fmt ' && size >= 16) {
      if (generated && format) return undefined;
      format = generated
        ? generatedWaveFormat(wav.subarray(start, start + size))
        : wav.readUInt16LE(start);
      if (generated && !format) return undefined;
      channels = wav.readUInt16LE(start + 2);
      sampleRate = wav.readUInt32LE(start + 4);
      bytesPerSecond = wav.readUInt32LE(start + 8);
      frameBytes = wav.readUInt16LE(start + 12);
      sampleBits = wav.readUInt16LE(start + 14);
    } else if (id === 'fact' && size >= 4) {
      frames = wav.readUInt32LE(start);
    } else if (id === 'data') {
      if (generated && dataStart) return undefined;
      dataStart = start;
      dataBytes += size;
    }
    offset = start + size + (size % 2);
  }
  if (!format || !channels || !sampleRate || !frameBytes || !dataBytes) return undefined;
  if (format === 1 || format === 3) {
    if (
      !sampleBits ||
      channels * Math.ceil(sampleBits / 8) !== frameBytes ||
      bytesPerSecond !== sampleRate * frameBytes ||
      dataBytes % frameBytes !== 0
    )
      return undefined;
  }
  const durationSec =
    frames && format !== 1 && format !== 3
      ? frames / sampleRate
      : bytesPerSecond
        ? dataBytes / bytesPerSecond
        : 0;
  return {
    durationSec,
    format,
    channels,
    sampleRate,
    frameBytes,
    sampleBits,
    dataStart,
    dataBytes,
  };
}

const mpeg1Bitrates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg2Bitrates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

// Duration estimates for catalog browsing can tolerate partial files. A generated result must
// contain complete Layer III frames through its end, including when tagged or variable bitrate.
function completeMp3(bytes: Uint8Array): boolean {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let end = data.length;
  if (data.toString('latin1', 0, 3) === 'ID3') {
    if (data.length < 10 || ![2, 3, 4].includes(data[3]!)) return false;
    for (const byte of data.subarray(6, 10)) {
      if (byte >= 128) return false;
      offset = offset * 128 + byte;
    }
    offset += data[3] === 4 && data[5]! & 0x10 ? 20 : 10;
  }
  if (end >= 128 && data.toString('latin1', end - 128, end - 125) === 'TAG') end -= 128;
  let frames = 0;
  let previousRate = 0;
  while (offset + 4 <= end) {
    const header = data.readUInt32BE(offset);
    const version = (header >>> 19) & 3;
    if (
      header >>> 21 !== 0x7ff ||
      version === 1 ||
      ((header >>> 17) & 3) !== 1 ||
      (header & 3) === 2
    )
      return false;
    const mpeg1 = version === 3;
    const bitrate = (mpeg1 ? mpeg1Bitrates : mpeg2Bitrates)[(header >>> 12) & 15];
    const base = [44100, 48000, 32000][(header >>> 10) & 3];
    if (!bitrate || !base) return false;
    const rate = base / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    if (frames && rate !== previousRate) return false;
    previousRate = rate;
    offset += Math.floor(((mpeg1 ? 144000 : 72000) * bitrate) / rate) + ((header >>> 9) & 1);
    if (++frames > 16384 || offset > end) return false;
  }
  return frames >= 2 && offset === end;
}

// Both renderer imports and host-generated sounds use the same path and atomic copy.
async function importAudio(
  root: string,
  project: string,
  file: { name: string; bytes: Uint8Array },
  durationSec: number,
): Promise<AudioRef> {
  const path = await projectPath(root, 'projects', project, 'audio', file.name);
  const saved = await storeFile(path, file.bytes, true);
  return { file: `audio/${basename(saved)}`, durationSec };
}

async function savedProject(root: string, project: string) {
  const file = await projectPath(root, 'projects', project, 'project.json');
  if (!(await fileInfo(file))?.isFile())
    throw new Error('Save the project before generating audio.');
  const audio = await projectPath(root, 'projects', project, 'audio');
  const audioInfo = await fileInfo(audio);
  if (audioInfo && !audioInfo.isDirectory()) throw new Error('The audio folder is unavailable.');
  return { folder: await lstat(dirname(file), { bigint: true }), audio };
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.ino > 0n && a.dev === b.dev && a.ino === b.ino;
}

// Generation can run for minutes. Verify the saved project before requesting audio and again
// before import so deleting or replacing its folder cannot silently create a new project.
export async function prepareGeneratedAudio(library: string, project: string) {
  const root = resolve(library);
  const original = await savedProject(root, project);
  return async (bytes: Uint8Array, sourceDurationSec?: number): Promise<AudioRef> => {
    const current = await savedProject(root, project);
    if (!sameFile(current.folder, original.folder)) {
      throw new Error('The project folder changed during generation.');
    }
    if (
      sourceDurationSec !== undefined &&
      (!Number.isFinite(sourceDurationSec) || sourceDurationSec <= 0 || sourceDurationSec > 60)
    ) {
      throw new Error('The submitted audio duration must be positive and at most 60 seconds.');
    }
    const duration = waveInfo(bytes, true)?.durationSec;
    const name = `gen-${randomUUID()}`;
    if (duration)
      return importAudio(
        root,
        project,
        { name: name + '.wav', bytes },
        sourceDurationSec ?? duration,
      );
    if (sourceDurationSec !== undefined && completeMp3(bytes)) {
      return importAudio(root, project, { name: name + '.mp3', bytes }, sourceDurationSec);
    }
    throw new Error('The service returned an invalid or empty WAV or MP3 file.');
  };
}

// Only samples from the requested region leave the host. The native render includes an extra
// second for tails and can add ancillary chunks. Rebuild a minimal WAV from complete frames.
export const maxRenderSourceBytes = 24 * 1024 * 1024;

export function renderedDuration(bytes: Uint8Array): number {
  const duration = waveInfo(bytes, true)?.durationSec;
  if (!duration) throw new Error('The source render is not a supported WAV.');
  return duration;
}

function selectedWave(bytes: Buffer, seconds: number): Buffer {
  const info = waveInfo(bytes, true);
  if (!info || info.channels > 2) throw new Error('The source render is not a supported WAV.');
  const size = Math.max(1, Math.round(seconds * info.sampleRate)) * info.frameBytes;
  if (size > info.dataBytes) throw new Error('The source render is shorter than the selection.');
  const result = Buffer.alloc(44 + size + (size % 2));
  result.write('RIFF', 0);
  result.writeUInt32LE(result.length - 8, 4);
  result.write('WAVEfmt ', 8);
  result.writeUInt32LE(16, 16);
  result.writeUInt16LE(info.format, 20);
  result.writeUInt16LE(info.channels, 22);
  result.writeUInt32LE(info.sampleRate, 24);
  result.writeUInt32LE(info.sampleRate * info.frameBytes, 28);
  result.writeUInt16LE(info.frameBytes, 32);
  result.writeUInt16LE(info.sampleBits, 34);
  result.write('data', 36);
  result.writeUInt32LE(size, 40);
  bytes.copy(result, 44, info.dataStart, info.dataStart + size);
  return result;
}

interface SourceReply {
  ready?: boolean;
  ok?: boolean;
  bytes?: Buffer;
  error?: string;
}

async function renderWorker(repo: string, audio: string, expected: BigIntStats, name: string) {
  const directory = await open(
    audio,
    constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY,
  );
  let child: ChildProcess;
  try {
    if (!sameFile(expected, await directory.stat({ bigint: true })))
      throw new Error('The source render folder changed.');
    child = fork(
      resolve(repo, 'src/host/render-source-fs.cjs'),
      [name, String(maxRenderSourceBytes)],
      {
        cwd: audio,
        stdio: ['ignore', 'ignore', 'ignore', directory.fd, 'ipc'],
        execArgv: [],
        env: { ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ASAR: '1' },
        serialization: 'advanced',
      },
    );
  } catch (error) {
    await directory.close();
    throw error;
  }
  let reply: ((result: SourceReply) => void) | undefined;
  const lost = () => reply?.({ error: 'The source render worker stopped.' });
  child.on('message', (message: SourceReply) => reply?.(message));
  child.on('error', lost);
  child.on('disconnect', lost);
  function request(method?: 'read' | 'park' | 'discard'): Promise<SourceReply> {
    return new Promise((resolveReply, reject) => {
      if (!child.connected) return reject(new Error('The source render worker stopped.'));
      const timeout = setTimeout(() => {
        if (child.connected) child.disconnect();
        reject(new Error('The source render file operation timed out.'));
      }, 15_000);
      reply = (result) => {
        clearTimeout(timeout);
        reply = undefined;
        if (result.error) reject(new Error(result.error));
        else resolveReply(result);
      };
      if (method)
        child.send(method, (error) => {
          if (error) lost();
        });
    });
  }
  // Register the startup listener synchronously after fork. Closing the parent's directory
  // before listening could lose a fast helper's ready message.
  try {
    if (!(await request()).ready) throw new Error('The source render worker was not ready.');
  } finally {
    await directory.close();
  }
  let finished = false;
  const closed = new Promise<void>((resolveExit) => {
    if (!child.connected) resolveExit();
    else child.once('disconnect', () => resolveExit());
  });
  return {
    closed,
    async park() {
      await request('park');
    },
    async read() {
      finished = true;
      const { bytes } = await request('read');
      if (!Buffer.isBuffer(bytes)) throw new Error('The source render could not be read.');
      return bytes;
    },
    async discard() {
      if (finished) return;
      finished = true;
      await request('discard');
    },
  };
}

interface RenderSource {
  slot: symbol;
  worker: Awaited<ReturnType<typeof renderWorker>>;
  project: string;
  source: string;
  seconds: number;
  folder: BigIntStats;
  audio: BigIntStats;
  timer: ReturnType<typeof setTimeout>;
}

// A reservation belongs to one editor frame. Nothing maps a renderer-supplied file path to a
// read. JUCE removes its destination before writing, so pin the directories across the render
// and verify the completed regular file against its open descriptor before and after reading.
export function createRenderSources(library: string, repo: string) {
  const root = resolve(library);
  const active = new WeakMap<object, RenderSource>();
  const preparing = new WeakSet<object>();
  // Reserve capacity before spawning so simultaneous preparations or timeouts cannot exceed
  // this host-wide limit. A queued native writer always keeps its own cleanup slot.
  const slots = new Set<symbol>();
  const retired = new Map<
    string,
    { owner: object; grant: RenderSource; parking: Promise<void>; closing?: Promise<void> }
  >();

  async function verifyFolder(grant: RenderSource) {
    const location = await savedProject(root, grant.project);
    const audio = await lstat(location.audio, { bigint: true });
    if (
      !sameFile(grant.folder, location.folder) ||
      !audio.isDirectory() ||
      !sameFile(grant.audio, audio)
    ) {
      throw new Error('The source render folder changed.');
    }
  }

  function take(owner: object, project: string, source: string) {
    const grant = active.get(owner);
    if (!grant || grant.project !== project || grant.source !== source) return;
    clearTimeout(grant.timer);
    active.delete(owner);
    return grant;
  }

  async function finish(grant: RenderSource) {
    try {
      await grant.worker.discard();
    } finally {
      slots.delete(grant.slot);
    }
  }

  // An unsuccessful generation request cannot acknowledge a queued native writer.
  async function discardActive(owner: object, project: string, source: string) {
    const grant = take(owner, project, source);
    if (grant) await finish(grant);
  }

  async function discard(owner: object, project: string, source: string, pendingNative = false) {
    const prior = retired.get(source);
    if (prior) {
      if (prior.owner !== owner || prior.grant.project !== project) return;
      if (prior.closing) return prior.closing;
      if (pendingNative) return prior.parking;
      // A native completion may arrive while the immediate unlink is still in progress.
      prior.closing = prior.parking.finally(async () => {
        try {
          await finish(prior.grant);
        } finally {
          retired.delete(source);
        }
      });
      return prior.closing;
    }
    if (!pendingNative) return discardActive(owner, project, source);
    const grant = take(owner, project, source);
    if (!grant) return;
    const parking = grant.worker.park();
    retired.set(source, { owner, grant, parking });
    try {
      await parking;
    } catch (error) {
      if (retired.delete(source)) await finish(grant);
      throw error;
    }
  }

  return {
    async reserve(owner: object, project: string, durationSec: number) {
      if (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 60) {
        throw new Error('Select a region up to 60 seconds long.');
      }
      if (preparing.has(owner) || active.has(owner))
        throw new Error('A source render is already in progress.');
      if (slots.size >= 4)
        throw new Error(
          'Four source renders are still pending. Wait for them to finish or restart the Mac app.',
        );
      const slot = Symbol();
      slots.add(slot);
      preparing.add(owner);
      try {
        const location = await savedProject(root, project);
        // A portable project may omit an empty audio folder. Save creates it explicitly.
        if (!(await fileInfo(location.audio))?.isDirectory())
          throw new Error('Save the project to create its audio folder before generating.');
        const audio = await lstat(location.audio, { bigint: true });
        if (!audio.isDirectory() || audio.ino <= 0n)
          throw new Error('The audio folder is unavailable.');
        const name = `src-${randomUUID()}.wav`;
        const file = await projectPath(root, 'projects', project, 'audio', name);
        const source = `audio/${name}`;
        const worker = await renderWorker(repo, location.audio, audio, name);
        const timer = setTimeout(() => {
          // A crashed renderer cannot report whether its native command was submitted.
          // Revoke reads but keep this bounded slot for any later write until the host exits.
          void discard(owner, project, source, true).catch(() => {});
        }, 300_000);
        timer.unref();
        const grant = {
          slot,
          project,
          source,
          worker,
          seconds: durationSec,
          folder: location.folder,
          audio,
          timer,
        };
        active.set(owner, grant);
        void worker.closed.then(() => {
          slots.delete(slot);
          if (retired.get(source)?.grant === grant) retired.delete(source);
          if (active.get(owner) === grant) take(owner, project, source);
        });
        try {
          await verifyFolder(grant);
          return { source, file };
        } catch (error) {
          await discard(owner, project, source);
          throw error;
        }
      } catch (error) {
        slots.delete(slot);
        throw error;
      } finally {
        preparing.delete(owner);
      }
    },
    discard,
    discardActive,
    async consume(
      owner: object,
      project: string,
      source: string,
      endSec?: number,
    ): Promise<Uint8Array> {
      const grant = take(owner, project, source);
      if (!grant) throw new Error('The source was not issued for this project and editor.');
      try {
        if (
          endSec !== undefined &&
          (!Number.isFinite(endSec) || endSec <= 0 || endSec > grant.seconds)
        ) {
          throw new Error('The repaint range must fit within the selected region.');
        }
        await verifyFolder(grant);
        const bytes = await grant.worker.read();
        await verifyFolder(grant);
        return selectedWave(bytes, grant.seconds);
      } finally {
        await finish(grant);
      }
    },
  };
}

export function createStorage(library: string): HostStorage {
  const root = resolve(library);
  const location = (...parts: string[]) => projectPath(root, 'projects', ...parts);
  return {
    async listProjects() {
      const projects = await location();
      await mkdir(projects, { recursive: true });
      const entries = await readdir(projects, { withFileTypes: true });
      const result = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !safeName(entry.name)) continue;
        const info = await fileInfo(join(projects, entry.name, 'project.json'));
        if (info?.isFile()) result.push({ name: entry.name, modifiedAt: info.mtimeMs });
      }
      return result;
    },
    async loadProject(name) {
      const path = await location(name, 'project.json');
      try {
        return JSON.parse(await readFile(path, 'utf8')) as Project;
      } catch (error) {
        if (hasCode(error, 'ENOENT')) return null;
        throw error;
      }
    },
    async saveProject(name, project) {
      const audio = await location(name, 'audio');
      await mkdir(audio, { recursive: true });
      await storeFile(
        await location(name, 'project.json'),
        JSON.stringify(project, null, 2) + '\n',
      );
    },
    async importAudio(project, file) {
      if (!(file.bytes instanceof Uint8Array)) throw new Error('Expected audio bytes');
      return importAudio(root, project, file, waveInfo(file.bytes, false)?.durationSec ?? 0);
    },
    async pathOf(project, file) {
      return location(project, ...file.split('/'));
    },
  };
}

type StorageCall = {
  [M in keyof HostStorage]: [M, ...Parameters<HostStorage[M]>];
}[keyof HostStorage];

export function register(context: {
  paths: HostContext['paths'];
  ipcMain: Pick<HostContext['ipcMain'], 'handle'>;
}): IsCurrentProject {
  const storage = createStorage(context.paths.library);
  const active = new WeakMap<WebContents, { name: string; revision: number }>();
  let revision = 0;
  context.ipcMain.handle(CHANNELS.storage, async (event, ...call: StorageCall) => {
    const request = ++revision;
    function remember(name: string) {
      if (
        event.sender &&
        event.senderFrame === event.sender.mainFrame &&
        (active.get(event.sender)?.revision ?? 0) < request
      ) {
        active.set(event.sender, { name, revision: request });
      }
    }
    switch (call[0]) {
      case 'listProjects':
        return storage.listProjects();
      case 'loadProject': {
        const project = await storage.loadProject(call[1]);
        if (project) remember(call[1]);
        return project;
      }
      case 'saveProject': {
        await storage.saveProject(call[1], call[2]);
        remember(call[1]);
        return;
      }
      case 'importAudio':
        return storage.importAudio(call[1], call[2]);
      case 'pathOf':
        return storage.pathOf(call[1], call[2]);
      default:
        throw new Error('Unknown storage method');
    }
  });
  return (sender, project) => active.get(sender)?.name === project;
}

/** Only the folder successfully loaded or saved by this window is its current project. */
export type IsCurrentProject = (sender: WebContents, project: string) => boolean;
