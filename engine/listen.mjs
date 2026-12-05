// A check by ear and hand: it MAKES SOUND. Put headphones on first.
//
//   node engine/listen.mjs [plugin.vst3]
//
// 1. The built-in sound plays a loop.
// 2. The melody is swapped while it plays; the long low note must keep sounding through the swaps.
// 3. With a plugin named: it loads, plays the loop, and opens its own window. Move a knob there:
//    each move is printed.
// 4. The MIDI keyboard plays the track for 20 seconds: each key is printed.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = process.env.ENGINE_BIN ?? join(here, 'dist/Engine.app/Contents/MacOS/Engine');
const pluginPath = process.argv[2];
const port = 47000 + Math.floor(Math.random() * 1000);
const child = spawn(bin, ['--port', String(port)], { stdio: ['ignore', 'ignore', 'ignore'] });
child.on('exit', (code, signal) => console.log(`engine exited code=${code} signal=${signal}`));

let socket;
for (let i = 0; i < 50 && !socket; i++) {
  await sleep(200);
  socket = await new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.once('connect', () => resolve(s));
    s.once('error', () => resolve(undefined));
  });
}
if (!socket) throw new Error('could not connect to the engine');

const waiting = new Map();
const counts = { paramChanged: 0, noteOn: 0, noteOff: 0, controller: 0 };
let printing = '';
let buffer = '';
socket.on('data', (d) => {
  buffer += d.toString('utf8');
  for (let i; (i = buffer.indexOf('\n')) >= 0; ) {
    const event = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    if (event.ev === 'error') console.log('  engine error:', event.message);
    if (event.ev === 'pluginStatus') {
      console.log(`  plugin ${event.status}${event.message ? `: ${event.message}` : ''}`);
      waiting.get(`slot:${event.slot}:${event.status}`)?.(event);
    }
    if (event.ev === 'paramChanged') {
      counts.paramChanged++;
      if (printing === 'params') console.log(`  moved: parameter ${event.param} = ${event.value.toFixed(3)}`);
    }
    if (event.ev === 'midiIn') {
      counts[event.message.type]++;
      if (printing === 'keys') console.log(`  keyboard: ${JSON.stringify(event.message)} at ${event.ticks === null ? 'stopped' : Math.round(event.ticks)}`);
    }
    if (event.re !== undefined) waiting.get(event.re)?.(event);
  }
});
const send = (command) => socket.write(JSON.stringify(command) + '\n');
const until = (key, ms) =>
  Promise.race([new Promise((resolve) => waiting.set(key, resolve)), sleep(ms).then(() => null)]);

const Q = 960;
let version = 0;
const melodies = [
  [72, 76, 79, 76, 72, 76, 79, 84],
  [72, 75, 79, 75, 72, 75, 79, 82],
  [74, 77, 81, 77, 74, 77, 81, 86],
  [72, 76, 79, 76, 72, 76, 79, 84],
];
const plan = (melody, instrument) => ({
  version: ++version,
  ppq: Q,
  tempoBpm: 100,
  meter: { numerator: 4, denominator: 4 },
  loop: { enabled: true, start: 0, length: Q * 8 },
  tracks: [
    {
      id: 't1',
      instrument,
      effects: [],
      volumeDb: -12,
      pan: 0,
      mute: false,
      solo: false,
      notes: [
        { start: 0, length: Q * 8 - 40, pitch: 48, velocity: 80 },
        ...melody.map((pitch, i) => ({ start: i * Q, length: Q / 2, pitch, velocity: i % 4 === 0 ? 100 : 72 })),
      ],
      controllers: [],
      lines: [],
      audio: [],
    },
  ],
});

await sleep(400);
console.log('1. Built-in sound: a two-bar loop with a long low note (8 seconds).');
send({ cmd: 'setPlan', plan: plan(melodies[0], null) });
send({ cmd: 'play' });
await sleep(8000);

console.log('2. Swapping the melody every 2.4 seconds. The long low note must not be cut or restarted.');
for (const melody of melodies.slice(1)) {
  send({ cmd: 'setPlan', plan: plan(melody, null) });
  console.log('  swapped');
  await sleep(2400);
}
send({ cmd: 'stop' });
await sleep(800);

if (pluginPath && existsSync(pluginPath)) {
  const slot = { slot: 's1', format: 'VST3', uid: pluginPath, params: {}, bypass: false };
  console.log(`3. Loading ${basename(pluginPath)}.`);
  send({ cmd: 'setPlan', plan: plan(melodies[0], slot) });
  if (await until('slot:s1:ready', 90000)) {
    send({ cmd: 'seek', ticks: 0 });
    send({ cmd: 'play' });
    console.log('  Playing the loop through the plugin (8 seconds).');
    await sleep(8000);
    console.log("  Opening the plugin's own window. Move a knob in it (15 seconds).");
    send({ cmd: 'showPlugin', slot: 's1', show: true });
    printing = 'params';
    await sleep(15000);
    printing = '';
    console.log(`  ${counts.paramChanged} parameter moves reported.`);
    send({ cmd: 'stop' });
  } else console.log('  The plugin did not load in 90 seconds.');
} else if (pluginPath) console.log(`3. Skipped: ${pluginPath} is not there.`);
else console.log('3. Skipped: no plugin named.');

console.log('4. Play the MIDI keyboard now (20 seconds). It should sound at once.');
send({ cmd: 'arm', track: 't1' });
printing = 'keys';
await sleep(20000);
printing = '';
console.log(`  ${counts.noteOn} notes, ${counts.controller} controller messages received.`);

send({ cmd: 'quit' });
await sleep(1200);
child.kill();
process.exit(0);
