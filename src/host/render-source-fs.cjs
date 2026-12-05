// One private worker owns exactly one source render. Its cwd is pinned to the approved audio
// directory even if it is renamed. The engine can replace the staged file but no path supplied
// by the renderer is ever opened or removed. Only the parent's private IPC is available.
const fs = require('node:fs');

const name = process.argv[2];
const limit = Number(process.argv[3]);
const flags = fs.constants;
const big = { bigint: true };
class SourceError extends Error {}

function sameFile(a, b) {
  return a.ino > 0n && a.ino === b.ino && a.dev === b.dev;
}

function confirmDirectory() {
  const anchor = fs.fstatSync(3, big);
  if (!anchor.isDirectory() || !sameFile(anchor, fs.statSync('.', big))) {
    throw new SourceError('The source render folder changed.');
  }
}

let reserved = false;
let retired = false;
let watcher;
let sweep;
function unlinkSource() {
  if (!reserved) return;
  confirmDirectory();
  try {
    fs.unlinkSync(name);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// A queued native command can open its output after the editor has timed out. Keep only
// unlink authority for that exact name, anchored to the original directory, until it settles.
function park() {
  if (!retired) {
    retired = true;
    const reap = () => {
      try {
        unlinkSource();
      } catch {
        /* Retry on the next sweep and at native settlement. */
      }
    };
    try {
      watcher = fs.watch('.', (_event, file) => {
        if (file === null || file === name) reap();
      });
      watcher.on('error', () => watcher.close());
    } catch {
      // Some filesystems do not support watchers. The bounded sweep checks the same entry.
    }
    sweep = setInterval(reap, 15000);
    sweep.unref();
  }
  unlinkSource();
}

function cleanup() {
  watcher?.close();
  clearInterval(sweep);
  unlinkSource();
  reserved = false;
}

function read() {
  confirmDirectory();
  const before = fs.lstatSync(name, big);
  if (!before.isFile() || before.nlink !== 1n)
    throw new SourceError('The WAV source must be a regular file.');
  const fd = fs.openSync(name, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd, big);
    if (!opened.isFile() || !sameFile(before, opened) || opened.nlink !== 1n)
      throw new SourceError('The source render changed.');
    if (opened.size <= 0n || opened.size > BigInt(limit))
      throw new SourceError('The source WAV must be nonempty and at most 24 MiB.');
    const bytes = Buffer.alloc(Number(opened.size));
    let position = 0;
    while (position < bytes.length) {
      const count = fs.readSync(
        fd,
        bytes,
        position,
        Math.min(bytes.length - position, 1024 * 1024),
        position,
      );
      if (!count) throw new SourceError('The source render is incomplete.');
      position += count;
    }
    const final = fs.fstatSync(fd, big);
    if (
      final.ctimeNs !== opened.ctimeNs ||
      final.size !== opened.size ||
      final.nlink !== 1n ||
      !sameFile(final, fs.lstatSync(name, big))
    )
      throw new SourceError('The source render changed.');
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function failure(error) {
  return {
    error: error instanceof SourceError ? error.message : 'The WAV source could not be verified.',
  };
}

if (
  !process.send ||
  !flags.O_NOFOLLOW ||
  !/^src-[0-9a-f-]{36}\.wav$/.test(name) ||
  !Number.isSafeInteger(limit) ||
  limit < 1
)
  process.exit(1);
process.once('disconnect', () => {
  try {
    cleanup();
  } finally {
    process.exit(0);
  }
});

try {
  confirmDirectory();
  const fd = fs.openSync(
    name,
    flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW | flags.O_WRONLY,
    0o600,
  );
  reserved = true;
  fs.closeSync(fd);
  process.on('message', (method) => {
    let reply;
    try {
      if (method === 'park') {
        park();
        if (process.connected) process.send({ ok: true });
        return;
      }
      if (method === 'read' && !retired) reply = { bytes: read() };
      else if (method === 'discard') reply = { ok: true };
      else throw new SourceError('Invalid source operation.');
    } catch (error) {
      reply = failure(error);
    }
    try {
      cleanup();
    } catch (error) {
      reply = failure(error);
    }
    if (process.connected) process.send(reply, () => process.disconnect());
  });
  process.send({ ready: true });
} catch (error) {
  process.send(failure(error), () => process.disconnect());
}
