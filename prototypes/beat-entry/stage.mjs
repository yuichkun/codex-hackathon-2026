// Dependency-free localhost server for the player's Mac.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { DECISION_PATH, handleGrooveDecision } from './decision-server.mjs';
import { serveLocalKit } from './local-kit-server.mjs';

const root = new URL('./', import.meta.url);
const html = await readFile(new URL('index.html', root), 'utf8');
// Serve only the classic scripts and stylesheets actually used by this page.
const assets = new Set(Array.from(html.matchAll(/(?:src|href)="\.\/([\w/-]+\.(?:js|css))"/g), match => '/' + match[1]));

async function servePage(req, res, origin) {
  const path = new URL(req.url, origin).pathname;
  if (path === DECISION_PATH) {
    const options = { method: req.method, headers: req.headers };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      options.body = Readable.toWeb(req);
      options.duplex = 'half';
    }
    const result = await handleGrooveDecision(new Request(origin + path, options), { apiKey: process.env.OPENAI_API_KEY });
    res.writeHead(result.status, Object.fromEntries(result.headers));
    res.end(await result.text());
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  if (path !== '/' && !assets.has(path)) {
    res.writeHead(404).end();
    return;
  }
  const data = path === '/' ? html : await readFile(new URL(path.slice(1), root));
  const type = path === '/' ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript';
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = createServer((req, res) => {
  const host = '127.0.0.1:' + server.address().port;
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
    res.writeHead(403).end();
    return;
  }
  const fail = () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  };
  Promise.resolve(serveLocalKit(req, res, () => servePage(req, res, 'http://' + host).catch(fail))).catch(fail);
});

server.once('error', error => {
  if (error.code !== 'EADDRINUSE') throw error;
  // A running Vite session can keep port 3000; this launcher gets its own tab.
  server.listen(0, '127.0.0.1');
});
server.once('listening', () => {
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  console.log('Beat Entry: ' + url);
  if (process.platform === 'darwin') {
    spawn('open', [url], { stdio: 'ignore' }).on('error', () => console.log('Open the address above in your browser.'));
  }
});
server.listen(3000, '127.0.0.1');
