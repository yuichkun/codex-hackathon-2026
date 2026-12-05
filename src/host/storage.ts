// The Electron host stores each song as a portable project.json and relative audio files.
// The filesystem implementation also runs without Electron, against a caller-supplied library.
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
function durationSeconds(bytes: Uint8Array, generated: boolean): number {
  const wav = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE') return 0;
  const end = 8 + wav.readUInt32LE(4);
  if (end > wav.length) return 0;
  let format = 0;
  let channels = 0;
  let frameBytes = 0;
  let sampleBits = 0;
  let bytesPerSecond = 0;
  let sampleRate = 0;
  let frames = 0;
  let dataBytes = 0;
  for (let offset = 12; offset < end;) {
    if (offset + 8 > end) return 0;
    const id = wav.toString('latin1', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > end) return 0;
    if (id === 'fmt ' && size >= 16) {
      if (generated && format) return 0;
      format = generated
        ? generatedWaveFormat(wav.subarray(start, start + size))
        : wav.readUInt16LE(start);
      if (generated && !format) return 0;
      channels = wav.readUInt16LE(start + 2);
      sampleRate = wav.readUInt32LE(start + 4);
      bytesPerSecond = wav.readUInt32LE(start + 8);
      frameBytes = wav.readUInt16LE(start + 12);
      sampleBits = wav.readUInt16LE(start + 14);
    } else if (id === 'fact' && size >= 4) {
      frames = wav.readUInt32LE(start);
    } else if (id === 'data') {
      dataBytes += size;
    }
    offset = start + size + (size % 2);
  }
  if (!format || !channels || !sampleRate || !frameBytes || !dataBytes) return 0;
  if (format === 1 || format === 3) {
    if (
      !sampleBits ||
      channels * Math.ceil(sampleBits / 8) !== frameBytes ||
      bytesPerSecond !== sampleRate * frameBytes ||
      dataBytes % frameBytes !== 0
    )
      return 0;
    return dataBytes / bytesPerSecond;
  }
  if (frames) return frames / sampleRate;
  return bytesPerSecond ? dataBytes / bytesPerSecond : 0;
}

// Both renderer imports and host-generated sounds use the same path, duration and atomic copy.
async function importAudio(
  root: string,
  project: string,
  file: { name: string; bytes: Uint8Array },
  requireWave = false,
): Promise<AudioRef> {
  if (!(file.bytes instanceof Uint8Array)) throw new Error('Expected audio bytes');
  const durationSec = durationSeconds(file.bytes, requireWave);
  if (requireWave && durationSec <= 0)
    throw new Error('The service returned an invalid or empty WAV file.');
  const path = await projectPath(root, 'projects', project, 'audio', file.name);
  const saved = await storeFile(path, file.bytes, true);
  return { file: `audio/${basename(saved)}`, durationSec };
}

// Generation can run for minutes. Verify the saved project before requesting audio and again
// before import so deleting or replacing its folder cannot silently create a new project.
export async function prepareGeneratedAudio(library: string, project: string) {
  const root = resolve(library);
  async function checkProject() {
    const file = await projectPath(root, 'projects', project, 'project.json');
    if (!(await fileInfo(file))?.isFile())
      throw new Error('Save the project before generating audio.');
    const audio = await projectPath(root, 'projects', project, 'audio');
    const audioInfo = await fileInfo(audio);
    if (audioInfo && !audioInfo.isDirectory()) throw new Error('The audio folder is unavailable.');
    return lstat(dirname(file), { bigint: true });
  }
  const original = await checkProject();
  return async (bytes: Uint8Array): Promise<AudioRef> => {
    const current = await checkProject();
    if (current.dev !== original.dev || current.ino !== original.ino) {
      throw new Error('The project folder changed during generation.');
    }
    return importAudio(root, project, { name: `gen-${randomUUID()}.wav`, bytes }, true);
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
    importAudio(project, file) {
      return importAudio(root, project, file);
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
