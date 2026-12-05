// Keep the Electron process's cwd fixed. A private Node child owns the verified directory
// handles and uses its own cwd for single-component lookups on both macOS and Linux.
import { fork, type ChildProcess } from 'node:child_process';
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

export interface CatalogFile {
  parts: string[];
  dirs: string[];
  stamp: string;
}

export interface SampleFile {
  read(offset: number, length: number): Promise<Buffer>;
  bytes(): Promise<Buffer>;
}

type Request =
  | { method: 'inventory' }
  | { method: 'open'; entry: CatalogFile }
  | { method: 'read'; file: number; offset: number; length: number }
  | { method: 'bytes' | 'close'; file: number };
interface Reply {
  id: number;
  value?: unknown;
  error?: string;
}

class SampleReader {
  private child: ChildProcess;
  private sequence = 0;
  private pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  readonly rootId: string;
  closed = false;

  constructor(rootId: string, path: string, library: string, directoryFd: number) {
    this.rootId = rootId;
    this.child = fork(path, [library], {
      cwd: library,
      stdio: ['ignore', 'ignore', 'ignore', directoryFd, 'ipc'],
      execArgv: [],
      env: { ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ASAR: '1' },
      serialization: 'advanced',
    });
    this.child.on('error', () => this.close());
    this.child.on('disconnect', () => this.close());
    this.child.on('exit', () => this.close());
    this.child.on('message', (message: unknown) => {
      const reply = message as Reply;
      if (!Number.isSafeInteger(reply?.id)) return this.close();
      const request = this.pending.get(reply.id);
      if (!request) return;
      this.pending.delete(reply.id);
      if (reply.error) request.reject(new Error(reply.error));
      else request.resolve(reply.value);
    });
  }

  private request<T>(message: Request): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The sample library is unavailable.'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
      this.child.send({ id, ...message }, (error) => {
        if (error) this.close();
      });
    });
  }

  async inventory() {
    const entries = await this.request<[string, CatalogFile][]>({ method: 'inventory' });
    return new Map(entries);
  }

  async readRegular<T>(entry: CatalogFile, read: (file: SampleFile, size: number) => Promise<T>) {
    const opened = await this.request<{ file: number; size: number } | null>({
      method: 'open',
      entry,
    });
    if (!opened) return;
    const { file, size } = opened;
    try {
      const handle: SampleFile = {
        read: (offset, length) => this.request<Buffer>({ method: 'read', file, offset, length }),
        bytes: () => this.request<Buffer>({ method: 'bytes', file }),
      };
      return await read(handle, size);
    } finally {
      if (!this.closed) await this.request({ method: 'close', file });
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.child.kill();
    for (const request of this.pending.values()) {
      request.reject(new Error('The sample library could not verify its directory.'));
    }
    this.pending.clear();
  }
}

export function createSampleFiles(library: string, workerPath: string) {
  let reader: SampleReader | undefined;
  let disposed = false;
  let pinned: { id: string; directory: FileHandle } | undefined;

  async function current() {
    // This is the existing host-configured library. The child must prove that its cwd
    // is this still-open directory before it can enumerate samples or open a file.
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY;
    if (disposed || !constants.O_NOFOLLOW || !constants.O_DIRECTORY) return;
    let root: FileHandle | undefined;
    try {
      root = await open(library, flags);
      const stat = await root.stat({ bigint: true });
      if (disposed || !stat.isDirectory() || stat.ino <= 0n) return;
      const id = `${stat.dev}:${stat.ino}`;
      if (pinned && pinned.id !== id) {
        reader?.close();
        return;
      }
      // Keep the original root alive even if the worker exits. A replacement at the
      // same configured name cannot become the approved library within this session.
      if (!pinned) {
        pinned = { id, directory: root };
        root = undefined;
      }
      if (!reader || reader.closed) {
        reader = new SampleReader(id, workerPath, library, pinned.directory.fd);
      }
      return reader;
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'ESTALE'].includes(String(error.code))
      ) {
        reader?.close();
        return undefined;
      }
      throw error;
    } finally {
      await root?.close();
    }
  }

  return {
    async inventory() {
      const active = await current();
      return active ? active.inventory() : new Map<string, CatalogFile>();
    },
    async readRegular<T>(entry: CatalogFile, read: (file: SampleFile, size: number) => Promise<T>) {
      const active = await current();
      if (active && entry.dirs[0] === active.rootId) return active.readRegular(entry, read);
    },
    dispose() {
      disposed = true;
      reader?.close();
      void pinned?.directory.close();
      pinned = undefined;
    },
  };
}
