import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isLocalKitRequest, LOCAL_KIT_PATH, serveLocalKit} from '../local-kit-server.mjs';

function localRequest() {
  return {
    socket: {localAddress: '127.0.0.1', remoteAddress: '127.0.0.1',
      server: {address: () => ({address: '127.0.0.1', port: 3000})}},
    headers: {host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty'}
  };
}

test('allows same-origin browser fetches on a specifically bound loopback server', () => {
  const req = localRequest();
  assert.ok(isLocalKitRequest(req));
  req.headers.host = 'localhost:3000';
  req.headers.origin = 'http://localhost:3000';
  req.headers.referer = 'http://localhost:3000/';
  assert.ok(isLocalKitRequest(req));
  const v6 = localRequest();
  v6.socket.server.address = () => ({address: '::1', port: 3000});
  v6.socket.localAddress = v6.socket.remoteAddress = '::1';
  v6.headers.host = '[::1]:3000';
  assert.ok(isLocalKitRequest(v6));
});

test('rejects wildcard listeners, external peers, differing origins, forwards, and direct navigations', () => {
  for (const mutate of [
    req => req.socket.server.address = () => ({address: '0.0.0.0', port: 3000}),
    req => req.socket.server.address = () => ({address: '::', port: 3000}),
    req => req.socket.localAddress = '192.0.2.1',
    req => req.socket.remoteAddress = '192.0.2.2',
    req => req.headers.host = '127.0.0.1.example:3000',
    req => req.headers.host = '127.0.0.1:8000',
    req => req.headers.origin = 'https://outside.example',
    req => req.headers.referer = 'http://127.0.0.1:1234/',
    req => req.headers.forwarded = 'for=127.0.0.1',
    req => req.headers['x-forwarded-host'] = 'preview.example',
    req => req.headers['x-real-ip'] = '127.0.0.1',
    req => req.headers.via = '1.1 proxy',
    req => req.headers['sec-fetch-site'] = 'cross-site',
    req => delete req.headers['sec-fetch-site'],
    req => req.headers['sec-fetch-mode'] = 'navigate',
    req => req.headers['sec-fetch-dest'] = 'iframe',
  ]) {
    const req = localRequest();
    mutate(req);
    assert.equal(isLocalKitRequest(req), false, String(mutate));
  }
});

test('a different file of the same size never becomes the downloadable kit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-route-'));
  const prior = process.env.BEAT_ENTRY_KIT_PATH;
  try {
    const path = join(dir, 'CPA_BBL_80_Notorious_Kit.zip');
    await writeFile(path, Buffer.alloc(1911671, 1));
    process.env.BEAT_ENTRY_KIT_PATH = path;
    const req = Object.assign(localRequest(), {method: 'GET', url: LOCAL_KIT_PATH});
    const headers = {};
    let status, body;
    const res = {setHeader(k, v) {headers[k] = v;}, writeHead(code) {status = code;}, end(bytes) {body = bytes;}};
    await serveLocalKit(req, res, () => assert.fail('kit URL passed through'));
    assert.equal(status, 404);
    assert.equal(body, undefined);
    assert.equal(headers['Cache-Control'], 'private, no-store');
  } finally {
    if (prior === undefined) delete process.env.BEAT_ENTRY_KIT_PATH;
    else process.env.BEAT_ENTRY_KIT_PATH = prior;
    await rm(dir, {recursive: true, force: true});
  }
});
