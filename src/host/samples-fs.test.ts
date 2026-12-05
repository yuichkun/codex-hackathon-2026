// Exercise the worker's inventory message with synthetic directory identities. The only
// real file read here is the worker source; all worker filesystem and process calls are doubles.
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vite-plus/test';

const workerSource = readFileSync(new URL('./samples-fs.cjs', import.meta.url), 'utf8');

function inventory(enteredDirectory: number, pathMismatch?: 'startup' | 'message') {
  const approved = '/fixture/library';
  const other = '/fixture/other';
  let cwdPath = pathMismatch === 'startup' ? other : approved;
  const root = 3;
  const openedDirectory = 4;
  let cwd = root;
  const stat = (inode: number) => ({ dev: 1n, ino: BigInt(inode), isDirectory: () => true });
  const fs = {
    constants: { O_RDONLY: 0, O_DIRECTORY: 1, O_NOFOLLOW: 2, O_NONBLOCK: 4 },
    fstatSync: stat,
    statSync: () => stat(cwd),
    realpathSync: { native: () => cwdPath },
    openSync(name: string) {
      expect(name).toBe('samples');
      return openedDirectory;
    },
    closeSync: vi.fn(),
    readdirSync: vi.fn(() => []),
  };
  const events = new EventEmitter();
  const send = vi.fn();
  const stopped = new Error('Worker exited');
  const exit = vi.fn((_code: number) => {
    throw stopped;
  });
  try {
    runInNewContext(workerSource, {
      require(name: string) {
        expect(name).toBe('node:fs');
        return fs;
      },
      process: {
        argv: ['node', 'sample-worker', approved],
        on: events.on.bind(events),
        send,
        exit,
        chdir(name: string) {
          expect(['samples', '..']).toContain(name);
          cwd = name === 'samples' ? enteredDirectory : root;
        },
      },
    });
    if (pathMismatch === 'message') cwdPath = other;
    events.emit('message', { id: 1, method: 'inventory' });
  } catch (error) {
    if (error !== stopped) throw error;
  }
  return { exit, send, readdir: fs.readdirSync };
}

it('enumerates the samples directory when cwd matches its opened descriptor', () => {
  const { exit, send, readdir } = inventory(4);
  expect(exit).not.toHaveBeenCalled();
  expect(readdir).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toEqual({ id: 1, value: [] });
});

it('stops before enumeration when cwd differs from the opened directory', () => {
  const { exit, readdir } = inventory(5);
  expect(exit).toHaveBeenCalledWith(1);
  expect(readdir).not.toHaveBeenCalled();
});

it.each(['startup', 'message'] as const)(
  'stops before enumeration if the canonical library path differs at %s',
  (stage) => {
    const { exit, readdir } = inventory(4, stage);
    expect(exit).toHaveBeenCalledWith(1);
    expect(readdir).not.toHaveBeenCalled();
  },
);
