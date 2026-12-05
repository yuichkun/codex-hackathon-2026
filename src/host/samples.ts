// Index regular audio files under the host's approved library/samples. The page receives
// relative display paths and stable catalog IDs; only IDs from this index can retrieve bytes.
import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir, type FileHandle } from 'node:fs/promises';
import { basename, extname, join, resolve } from 'node:path';
import { CHANNELS, type HostSamples, type SampleInfo } from './api.ts';
import type { HostContext } from './context.ts';

const audioExtension = /\.(wav|wave|aif|aiff|aifc|mp3)$/i;

function unavailable(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(String(error.code))
  );
}

// The root comes from host configuration. Each subsequent component comes from readdir,
// including the components checked again when a previously listed ID is opened.
async function entryStat(library: string, parts: string[]): Promise<Stats | undefined> {
  try {
    let path = library;
    let stat = await lstat(path);
    for (const part of parts) {
      if (!stat.isDirectory()) return;
      path = join(path, part);
      stat = await lstat(path);
    }
    return stat;
  } catch (error) {
    if (!unavailable(error)) throw error;
  }
}

async function readRegular<T>(
  library: string,
  parts: string[],
  read: (file: FileHandle, size: number) => Promise<T>,
): Promise<T | undefined> {
  const expected = await entryStat(library, parts);
  if (!expected?.isFile()) return;
  let handle: FileHandle | undefined;
  try {
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    handle = await open(join(library, ...parts), flags);
    const actual = await handle.stat();
    const current = await entryStat(library, parts);
    if (
      !actual.isFile() ||
      !current?.isFile() ||
      actual.dev !== expected.dev ||
      actual.ino !== expected.ino ||
      actual.dev !== current.dev ||
      actual.ino !== current.ino
    )
      return;
    return await read(handle, actual.size);
  } catch (error) {
    if (!unavailable(error)) throw error;
  } finally {
    await handle?.close();
  }
}

type CatalogFile = { parts: string[]; stamp: string };

async function inventory(library: string) {
  const files = new Map<string, CatalogFile>();
  async function visit(parts: string[]) {
    if (!(await entryStat(library, parts))?.isDirectory()) return;
    try {
      const entries = await readdir(join(library, ...parts), { withFileTypes: true });
      for (const entry of entries) {
        const child = [...parts, entry.name];
        if (entry.isDirectory()) await visit(child);
        else if (
          entry.isFile() &&
          (audioExtension.test(entry.name) || entry.name.endsWith('.json'))
        ) {
          const info = await entryStat(library, child);
          if (!info?.isFile()) continue;
          files.set(child.slice(1).join('/'), {
            parts: child,
            stamp: [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':'),
          });
        }
      }
    } catch (error) {
      if (!unavailable(error)) throw error;
    }
  }
  await visit(['samples']);
  return files;
}

type Metadata = Pick<SampleInfo, 'bpm' | 'key' | 'kind' | 'tags'>;

function fromPath(path: string): Metadata {
  const stem = path.slice(0, -extname(path).length);
  const tokens = stem.split(/[\s_./-]+/).filter(Boolean);
  const bpm = stem.match(/(?:^|[^\da-z])(\d+(?:\.\d+)?)\s*bpm(?:$|[^\da-z])/i);
  const key = tokens.findLast((token) => /^[a-g](?:#|b)?(?:m|maj|min|major|minor)?$/i.test(token));
  const instruments = /^(drums?|bass|vocals?|guitars?|keys|synths?|percussion|fx)$/i;
  const kind =
    tokens.find((token) => instruments.test(token)) ??
    path.split('/').at(-2) ??
    tokens.find((token) => /^(loops?|oneshots?)$/i.test(token));
  const tags = tokens.filter((token) => token !== key && !/^\d+bpm$/i.test(token));
  return {
    ...(bpm && Number(bpm[1]) > 0 && { bpm: Number(bpm[1]) }),
    ...(key && { key }),
    ...(kind && { kind }),
    tags: [...new Set(tags)],
  };
}

async function sidecarMetadata(file: FileHandle, size: number): Promise<Partial<Metadata>> {
  if (size > 64 * 1024) return {};
  const buffer = Buffer.alloc(size);
  const { bytesRead } = await file.read(buffer, 0, size, 0);
  let value: unknown;
  try {
    value = JSON.parse(buffer.toString('utf8', 0, bytesRead));
  } catch {
    return {};
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const { bpm, kind, key, tags } = value as Record<string, unknown>;
  return {
    ...(typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0 && { bpm }),
    ...(typeof kind === 'string' && kind.trim() && { kind: kind.trim() }),
    ...(typeof key === 'string' && key.trim() && { key: key.trim() }),
    ...(Array.isArray(tags) && {
      tags: tags.filter((tag): tag is string => typeof tag === 'string' && !!tag.trim()),
    }),
  };
}

// Cache a small window. Chunked formats skip the audio payload, and unindexed MP3s can
// count frames of different bitrates without retaining the whole file in memory.
function headerReader(file: FileHandle, size: number) {
  let start = -1;
  let buffer: Buffer = Buffer.alloc(0);
  return async (offset: number, length: number) => {
    if (offset + length > size) return Buffer.alloc(0);
    if (start < 0 || offset < start || offset + length > start + buffer.length) {
      start = offset;
      const window = Buffer.alloc(Math.min(16 * 1024, size - offset));
      const { bytesRead } = await file.read(window, 0, window.length, offset);
      buffer = window.subarray(0, bytesRead);
    }
    return buffer.subarray(offset - start, offset - start + length);
  };
}

type ReadHeader = ReturnType<typeof headerReader>;

async function chunkDuration(read: ReadHeader, size: number, wav: boolean): Promise<number> {
  const header = await read(0, 12);
  const kind = header.toString('latin1', 8, 12);
  if (wav ? kind !== 'WAVE' : kind !== 'AIFF' && kind !== 'AIFC') return 0;
  if (header.toString('latin1', 0, 4) !== (wav ? 'RIFF' : 'FORM')) return 0;
  const end = Math.min(size, 8 + (wav ? header.readUInt32LE(4) : header.readUInt32BE(4)));
  let bytesPerSecond = 0;
  let dataBytes = 0;
  let sampleRate = 0;
  let frames = 0;
  for (let offset = 12; offset + 8 <= end;) {
    const chunk = await read(offset, 8);
    if (chunk.length !== 8) return 0;
    const name = chunk.toString('latin1', 0, 4);
    const length = wav ? chunk.readUInt32LE(4) : chunk.readUInt32BE(4);
    const data = offset + 8;
    if (data + length > end) return 0;
    if (wav && name === 'fmt ' && length >= 16) {
      const format = await read(data, 16);
      if (format.length < 16) return 0;
      sampleRate = format.readUInt32LE(4);
      bytesPerSecond = format.readUInt32LE(8);
    } else if (wav && name === 'fact' && length >= 4) {
      const fact = await read(data, 4);
      if (fact.length < 4) return 0;
      frames = fact.readUInt32LE(0);
    } else if (wav && name === 'data') {
      dataBytes += length;
    } else if (!wav && name === 'COMM' && length >= 18) {
      const comm = await read(data, 18);
      if (comm.length < 18) return 0;
      // AIFF stores its sampling rate as an 80-bit extended-precision float.
      const exponent = comm.readUInt16BE(8);
      const mantissa = comm.readUInt32BE(10) + comm.readUInt32BE(14) / 2 ** 32;
      const rate = mantissa * 2 ** (exponent - 16383 - 31);
      return Number.isFinite(rate) && rate >= 1 ? comm.readUInt32BE(2) / rate : 0;
    }
    offset = data + length + (length % 2);
  }
  if (frames && sampleRate) return frames / sampleRate;
  return bytesPerSecond ? dataBytes / bytesPerSecond : 0;
}

const mpeg1Rates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const mpeg2Rates = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

async function mp3Duration(read: ReadHeader, size: number): Promise<number> {
  const tag = await read(0, 10);
  let offset = 0;
  if (tag.length === 10 && tag.toString('latin1', 0, 3) === 'ID3') {
    for (const byte of tag.subarray(6)) {
      if (byte >= 128) return 0;
      offset = offset * 128 + byte;
    }
    offset += tag[3] === 4 && (tag[5]! & 0x10) ? 20 : 10;
  }
  let duration = 0;
  while (offset + 4 <= size) {
    const frame = await read(offset, 4);
    if (frame.length !== 4) break;
    const bits = frame.readUInt32BE(0);
    const version = (bits >>> 19) & 3;
    if (bits >>> 21 !== 0x7ff || version === 1 || ((bits >>> 17) & 3) !== 1) break;
    const mpeg1 = version === 3;
    const kbps = (mpeg1 ? mpeg1Rates : mpeg2Rates)[(bits >>> 12) & 15];
    const base = [44100, 48000, 32000][(bits >>> 10) & 3];
    if (!kbps || !base) break;
    const rate = base / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    const frameBytes = Math.floor(((mpeg1 ? 144000 : 72000) * kbps) / rate) + ((bits >>> 9) & 1);
    if (offset + frameBytes > size) break;
    const seconds = (mpeg1 ? 1152 : 576) / rate;
    if (duration === 0) {
      const mono = ((bits >>> 6) & 3) === 3;
      const sideInfo = mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17);
      const crc = bits & 0x10000 ? 0 : 2;
      const index = await read(offset + 4 + crc + sideInfo, 12);
      const signature = index.toString('latin1', 0, 4);
      if (
        index.length === 12 &&
        (signature === 'Xing' || signature === 'Info') &&
        (index.readUInt32BE(4) & 1)
      ) {
        const count = index.readUInt32BE(8);
        if (count > 0 && count <= size / 24) return count * seconds;
      }
    }
    duration += seconds;
    offset += frameBytes;
  }
  return duration;
}

async function sampleDuration(file: FileHandle, size: number, extension: string): Promise<number> {
  const read = headerReader(file, size);
  return extension.toLowerCase() === '.mp3'
    ? mp3Duration(read, size)
    : chunkDuration(read, size, /^\.wave?$/i.test(extension));
}

type CatalogItem = CatalogFile & { sample: SampleInfo };

export function createSampleLibrary(libraryDir: string): HostSamples & { dispose(): void } {
  const library = resolve(libraryDir);
  let cache = new Map<string, CatalogItem>();
  let scanVersion = 0;
  let indexedVersion = 0;
  const listeners = new Set<() => void>();
  let timer: NodeJS.Timeout | undefined;
  let signature: string | undefined;
  let polling = false;

  async function checkChanges() {
    if (polling || !listeners.size) return;
    polling = true;
    try {
      const files = await inventory(library);
      const next = JSON.stringify([...files].map(([path, file]) => [path, file.stamp]).sort());
      if (next !== signature) {
        signature = next;
        for (const notify of listeners) notify();
      }
    } catch (error) {
      console.error('Could not check the sample library for changes', error);
    } finally {
      polling = false;
    }
  }

  function stop() {
    clearInterval(timer);
    timer = undefined;
    signature = undefined;
  }

  return {
    async list() {
      const version = ++scanVersion;
      const files = await inventory(library);
      const nextCache = new Map<string, CatalogItem>();
      for (const [path, file] of files) {
        if (!audioExtension.test(path)) continue;
        const extension = extname(path);
        const sidecar =
          files.get(path.slice(0, -extension.length) + '.json') ?? files.get(path + '.json');
        const stamp = file.stamp + '/' + (sidecar?.stamp ?? '');
        const id = createHash('sha256').update(path).digest('hex');
        const cached = cache.get(id);
        let sample = cached?.stamp === stamp ? cached.sample : undefined;
        if (!sample) {
          const seconds = await readRegular(library, file.parts, (handle, size) =>
            sampleDuration(handle, size, extension),
          );
          if (seconds === undefined) continue;
          const metadata = fromPath(path);
          const extra = sidecar
            ? await readRegular(library, sidecar.parts, sidecarMetadata)
            : undefined;
          sample = {
            id,
            path,
            name: basename(path),
            seconds,
            ...metadata,
            ...extra,
            tags: [...new Set([...metadata.tags, ...(extra?.tags ?? [])])],
          };
        }
        nextCache.set(id, { parts: file.parts, stamp, sample });
      }
      // A slower scan must not replace the IDs from a newer refresh.
      if (version > indexedVersion) {
        indexedVersion = version;
        cache = nextCache;
      }
      return [...nextCache.values()]
        .map(({ sample }) => sample)
        .sort((a, b) => a.path.localeCompare(b.path));
    },
    async bytes(id) {
      const parts = cache.get(id)?.parts;
      const bytes = parts && (await readRegular(library, parts, (handle) => handle.readFile()));
      if (!bytes) throw new Error('Sample is unavailable. Refresh the sample library.');
      return Uint8Array.from(bytes);
    },
    onChange(listener) {
      listeners.add(listener);
      // Poll metadata only, so a missing samples directory can appear later and the
      // watcher never recursively follows directory links.
      if (!timer) {
        void checkChanges();
        timer = setInterval(() => void checkChanges(), 1000);
        timer.unref();
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) stop();
      };
    },
    dispose() {
      listeners.clear();
      stop();
    },
  };
}

export function register(context: HostContext): () => void {
  const samples = createSampleLibrary(context.paths.library);
  context.ipcMain.handle(CHANNELS.samples, (event, method: unknown, id?: unknown) => {
    const page = context.window()?.webContents;
    if (!page || event.senderFrame !== page.mainFrame) {
      throw new Error('Samples are only available in the project editor.');
    }
    if (method === 'list') return samples.list();
    if (method === 'bytes' && typeof id === 'string') return samples.bytes(id);
    throw new Error('Unknown sample request.');
  });
  samples.onChange(() => context.window()?.webContents.send(CHANNELS.samplesChanged));
  return () => samples.dispose();
}
