// The parent gives this private worker its approved library as both cwd and descriptor 3.
// Only this single-threaded child changes cwd. All descendant names are single components.
const fs = require('node:fs');

const rootFd = 3;
const flags = fs.constants;
const directoryFlags = flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW;
const fileFlags = flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK;
const big = { bigint: true };
const files = new Map();
let nextFile = 1;

function identity(stat) {
  if (typeof stat.dev !== 'bigint' || typeof stat.ino !== 'bigint' || stat.ino <= 0n) {
    throw new Error('Directory or file identity unavailable.');
  }
  return [stat.dev, stat.ino].join(':');
}

function stamp(stat) {
  return [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function confirmCwd(fd) {
  try {
    const directory = fs.fstatSync(fd, big);
    if (directory.isDirectory() && identity(fs.statSync('.', big)) === identity(directory)) return;
  } catch {
    // Continuing after a lost directory anchor could enumerate a different directory.
  }
  process.exit(1);
}

// The first anchor must also be the physical configured library. Reject paths whose
// ancestors resolve elsewhere, and a library moved away from its configured name.
function confirmRoot() {
  confirmCwd(rootFd);
  try {
    if (fs.realpathSync.native('.') === process.argv[2]) return;
  } catch {
    // An unlinked or inaccessible cwd has no verified location.
  }
  process.exit(1);
}

function component(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\0')
  );
}

function relevant(name) {
  return /\.(wav|wave|aif|aiff|aifc|mp3)$/i.test(name) || name.endsWith('.json');
}

function unavailable(error) {
  return ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'ESTALE'].includes(error?.code);
}

// Opening the child first pins the intended directory. chdir can race a rename, so check
// cwd against that descriptor before using it. Likewise verify the retained parent on return.
function inDirectory(parent, name, expected, visit) {
  let child;
  let entered = false;
  try {
    child = fs.openSync(name, directoryFlags);
    const id = identity(fs.fstatSync(child, big));
    if (expected !== undefined && id !== expected) return null;
    process.chdir(name);
    entered = true;
    confirmCwd(child);
    return visit(child, id);
  } catch (error) {
    if (!unavailable(error)) throw error;
    return null;
  } finally {
    if (entered) {
      try {
        process.chdir('..');
      } catch {
        process.exit(1);
      }
    }
    confirmCwd(parent);
    if (child !== undefined) fs.closeSync(child);
  }
}

function inventory() {
  const result = [];
  function scan(parent, parts, dirs) {
    for (const item of fs.readdirSync('.', { withFileTypes: true })) {
      const name = item.name;
      if (!component(name)) continue;
      const path = [...parts, name];
      if (item.isDirectory()) {
        inDirectory(parent, name, undefined, (child, id) => scan(child, path, [...dirs, id]));
      } else if (item.isFile() && relevant(name)) {
        try {
          const stat = fs.lstatSync(name, big);
          if (stat.isFile()) {
            result.push([path.slice(1).join('/'), { parts: path, dirs, stamp: stamp(stat) }]);
          }
        } catch (error) {
          if (!unavailable(error)) throw error;
        }
      }
    }
  }
  const library = identity(fs.fstatSync(rootFd, big));
  inDirectory(rootFd, 'samples', undefined, (child, id) => scan(child, ['samples'], [library, id]));
  return result;
}

function openEntry(entry) {
  if (
    !Array.isArray(entry?.parts) ||
    !Array.isArray(entry.dirs) ||
    entry.parts[0] !== 'samples' ||
    entry.parts.length < 2 ||
    entry.parts.length !== entry.dirs.length ||
    !entry.parts.every(component) ||
    !entry.dirs.every((id) => typeof id === 'string') ||
    !relevant(entry.parts.at(-1)) ||
    typeof entry.stamp !== 'string'
  )
    return null;
  if (identity(fs.fstatSync(rootFd, big)) !== entry.dirs[0]) return null;

  function descend(parent, index) {
    const name = entry.parts[index];
    if (index < entry.parts.length - 1) {
      return inDirectory(parent, name, entry.dirs[index + 1], (child) => descend(child, index + 1));
    }
    let fd;
    try {
      const before = fs.lstatSync(name, big);
      if (!before.isFile() || stamp(before) !== entry.stamp) return null;
      fd = fs.openSync(name, fileFlags);
      const actual = fs.fstatSync(fd, big);
      if (!actual.isFile() || stamp(actual) !== entry.stamp) return null;
      const size = Number(actual.size);
      if (!Number.isSafeInteger(size)) return null;
      const file = nextFile++;
      files.set(file, { fd, size, stamp: entry.stamp });
      fd = undefined;
      return { file, size };
    } catch (error) {
      if (!unavailable(error)) throw error;
      return null;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return descend(rootFd, 0);
}

// Always use an explicit offset, including for full bytes, so parsing and repeated
// requests for the same descriptor do not change the beginning of a later read.
function readBytes(file, offset, length) {
  const size = Math.max(0, Math.min(length, file.size - offset));
  const buffer = Buffer.alloc(size);
  let total = 0;
  while (total < size) {
    const length = Math.min(size - total, 1024 * 1024);
    const count = fs.readSync(file.fd, buffer, total, length, offset + total);
    if (count === 0) break;
    total += count;
  }
  if (stamp(fs.fstatSync(file.fd, big)) !== file.stamp) throw new Error('Sample changed.');
  return buffer.subarray(0, total);
}

function dispatch(message) {
  confirmRoot();
  if (message.method === 'inventory') return inventory();
  if (message.method === 'open') return openEntry(message.entry);
  const file = files.get(message.file);
  if (!file) throw new Error('Unknown file');
  switch (message.method) {
    case 'read':
      if (
        !Number.isSafeInteger(message.offset) ||
        message.offset < 0 ||
        !Number.isSafeInteger(message.length) ||
        message.length < 0 ||
        message.length > 65536
      ) {
        throw new Error('Invalid read range');
      }
      return readBytes(file, message.offset, message.length);
    case 'bytes':
      return readBytes(file, 0, file.size);
    case 'close':
      files.delete(message.file);
      fs.closeSync(file.fd);
      return null;
    default:
      throw new Error('Unknown request');
  }
}

if (!flags.O_DIRECTORY || !flags.O_NOFOLLOW || !process.send) process.exit(1);
confirmRoot();
process.on('disconnect', () => process.exit(0));
process.on('message', (message) => {
  if (!Number.isSafeInteger(message?.id)) return;
  let reply;
  try {
    reply = { id: message.id, value: dispatch(message) };
  } catch {
    // Keep absolute host paths and filesystem error details out of IPC.
    reply = { id: message.id, error: 'Sample filesystem request failed.' };
  }
  process.send(reply, (error) => {
    if (error) process.exit(1);
  });
});
