// Node development servers only. Never bundle this route into a hosted build.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export const LOCAL_KIT_PATH = '/local-notorious-kit.zip';
const archiveName = 'CPA_BBL_80_Notorious_Kit.zip';
// Identify the exact owner-supplied archive before exposing any local file.
const archiveSize = 1911671;
const archiveSha256 = 'ec63ea7d72cbef493a4389e84bfd7739e4432e7f51d10c74565c33ce2af1fcf3';
const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function isLocalKitRequest(req) {
  const listener = req.socket.server?.address();
  if (!listener || !loopback.has(listener.address) || !loopback.has(req.socket.localAddress)
      || !loopback.has(req.socket.remoteAddress)) return false;

  const headers = req.headers;
  const suffix = listener.port === 80 ? '' : ':' + listener.port;
  const allowedHosts = ['localhost', listener.address === '::1' ? '[::1]' : '127.0.0.1'];
  if (!allowedHosts.some(host => headers.host === host + suffix)) return false;
  if (Object.keys(headers).some(name => /^(forwarded$|via$|x-forwarded|x-real-ip$|x-client-ip$|true-client-ip$|cf-|x-envoy-|x-original-|x-rewrite-)/.test(name))) return false;
  if (headers.origin && headers.origin !== 'http://' + headers.host) return false;
  if (headers.referer) {
    try { if (new URL(headers.referer).origin !== 'http://' + headers.host) return false; }
    catch { return false; }
  }
  // A file import is a same-origin fetch. Navigations, embeds and cross-site
  // requests (including those from a different local development port) are denied.
  return headers['sec-fetch-site'] === 'same-origin'
    && headers['sec-fetch-dest'] === 'empty'
    && ['same-origin', 'cors'].includes(headers['sec-fetch-mode']);
}

async function readArchive(path) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== archiveSize) return null;
    const bytes = Buffer.alloc(archiveSize);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    return createHash('sha256').update(bytes).digest('hex') === archiveSha256 ? bytes : null;
  } catch {
    return null;
  } finally {
    if (handle) await handle.close();
  }
}

export async function serveLocalKit(req, res, next) {
  if (req.url?.split('?')[0] !== LOCAL_KIT_PATH) return next();
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET' || !isLocalKitRequest(req)) {
    res.writeHead(404);
    return res.end();
  }

  const override = process.env.BEAT_ENTRY_KIT_PATH;
  const paths = override === undefined ? [join(homedir(), 'Downloads', archiveName)]
    : isAbsolute(override) ? [override] : [];
  if (override === undefined && process.platform === 'darwin') {
    paths.push(join(homedir(), 'Library/Application Support/Splice/Beatmaker/Presets/From Splice', archiveName));
  }
  for (const path of paths) {
    const bytes = await readArchive(path);
    if (bytes) {
      res.writeHead(200, {'Content-Type': 'application/zip', 'Content-Length': bytes.length});
      return res.end(bytes);
    }
  }
  res.writeHead(404);
  res.end();
}
