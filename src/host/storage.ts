// The Electron host stores each song as a portable project.json and relative audio files.
// The filesystem implementation also runs without Electron, against a caller-supplied library.
import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import type { Project } from '../core/schema.ts';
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

// Other formats (and incomplete WAVE headers) have unknown duration until decoded.
function durationSeconds(bytes: Uint8Array): number {
  const wav = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return 0;
  const end = Math.min(wav.length, 8 + wav.readUInt32LE(4));
  let bytesPerSecond = 0;
  let sampleRate = 0;
  let frames = 0;
  let dataBytes = 0;
  for (let offset = 12; offset + 8 <= end;) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > end) return 0;
    if (id === 'fmt ' && size >= 16) {
      sampleRate = wav.readUInt32LE(start + 4);
      bytesPerSecond = wav.readUInt32LE(start + 8);
    } else if (id === 'fact' && size >= 4) {
      frames = wav.readUInt32LE(start);
    } else if (id === 'data') {
      dataBytes += size;
    }
    offset = start + size + (size % 2);
  }
  if (frames && sampleRate) return frames / sampleRate;
  return bytesPerSecond ? dataBytes / bytesPerSecond : 0;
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
      const path = await location(project, 'audio', file.name);
      const durationSec = durationSeconds(file.bytes);
      const saved = await storeFile(path, file.bytes, true);
      return { file: `audio/${basename(saved)}`, durationSec };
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
}): void {
  const storage = createStorage(context.paths.library);
  context.ipcMain.handle(CHANNELS.storage, (_event, ...call: StorageCall) => {
    switch (call[0]) {
      case 'listProjects':
        return storage.listProjects();
      case 'loadProject':
        return storage.loadProject(call[1]);
      case 'saveProject':
        return storage.saveProject(call[1], call[2]);
      case 'importAudio':
        return storage.importAudio(call[1], call[2]);
      case 'pathOf':
        return storage.pathOf(call[1], call[2]);
      default:
        throw new Error('Unknown storage method');
    }
  });
}
