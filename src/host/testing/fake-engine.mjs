#!/usr/bin/env node
// A TCP peer for the host tests. Each test gives the executable its own directory
// so it can observe the child PID and confirm that shutdown actually sent quit.
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const failOnce = new URL('fail-once', import.meta.url);
if (existsSync(failOnce)) {
  unlinkSync(failOnce);
  process.exit(1);
}
let plan = null;

const server = createServer(async (socket) => {
  const ready = Buffer.from(
    JSON.stringify({ ev: 'ready', protocol: 1, engine: 'fake', sampleRate: 48000, build: '音' }) +
      '\n',
  );
  // Split the three-byte build name across writes, inside a single JSON line.
  const split = ready.indexOf('音') + 1;
  socket.write(ready.subarray(0, split));
  await delay(40);
  socket.write(ready.subarray(split));

  const input = createInterface({ input: socket });
  input.on('line', (line) => {
    const command = JSON.parse(line);
    switch (command.cmd) {
      case 'listPlugins':
        socket.write(JSON.stringify({ ev: 'plugins', re: command.id, plugins: [] }) + '\n');
        break;
      case 'setPlan':
        plan = command.plan;
        break;
      case 'getState':
        socket.write(
          JSON.stringify({
            ev: 'state',
            re: command.id,
            slot: command.slot,
            state: JSON.stringify(plan),
          }) + '\n',
        );
        break;
      case 'seek':
        socket.write(
          JSON.stringify({ ev: 'position', ticks: command.ticks, playing: false }) +
            '\n{"ev":"levels","tracks":{},"master":-120}\n',
        );
        break;
      case 'quit':
        writeFileSync(new URL('quit', import.meta.url), String(process.pid));
        socket.end();
        server.close();
        break;
    }
  });
});

writeFileSync(new URL('pid', import.meta.url), String(process.pid));
// Startup is asynchronous even after spawn has succeeded.
await delay(70);
server.listen(port, '127.0.0.1');
