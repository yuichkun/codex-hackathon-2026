// Checks the native engine without making a sound: everything is rendered offline to files and
// measured. Run it on a Mac after building (engine/build.sh), outside any sandbox:
//
//   node engine/verify.mjs [plugin.vst3]
//
// The plugin checks run when the named VST3 instrument (default: FM8) is installed.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const dir = mkdtempSync(join(tmpdir(), 'engine-verify-'));
const here = dirname(fileURLToPath(import.meta.url));
const bin = process.env.ENGINE_BIN ?? join(here, 'dist/Engine.app/Contents/MacOS/Engine');
const pluginPath = process.argv[2] ?? '/Library/Audio/Plug-Ins/VST3/FM8.vst3';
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
const errors = [];
let buffer = '';
socket.on('data', (d) => {
  buffer += d.toString('utf8');
  for (let i; (i = buffer.indexOf('\n')) >= 0; ) {
    const event = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    if (event.ev === 'error') errors.push(event.message);
    if (event.re !== undefined) waiting.get(event.re)?.(event);
    if (event.ev === 'pluginStatus') waiting.get(`slot:${event.slot}:${event.status}`)?.(event);
  }
});
const send = (command) => socket.write(JSON.stringify(command) + '\n');
let nextId = 1;
const request = (command) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    send({ ...command, id });
  });
const until = (key, ms) =>
  Promise.race([new Promise((resolve) => waiting.set(key, resolve)), sleep(ms).then(() => null)]);

// ---- Reading the rendered files -----------------------------------------------------------------

function readWav(file) {
  const b = readFileSync(file);
  let at = 12;
  let format;
  let data;
  while (at + 8 <= b.length) {
    const id = b.toString('ascii', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') format = { channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (id === 'data') data = b.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  const bytes = format.bits / 8;
  const frames = Math.floor(data.length / bytes / format.channels);
  const channels = Array.from({ length: format.channels }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++)
    for (let c = 0; c < format.channels; c++)
      channels[c][f] = data.readIntLE((f * format.channels + c) * bytes, bytes) / 2 ** (format.bits - 1);
  return { ...format, channels };
}
const db = (x) => (x <= 1e-7 ? -140 : 20 * Math.log10(x));
function rms(wav, channel, from, to) {
  const a = wav.channels[channel];
  let sum = 0;
  const start = Math.floor(from * wav.rate);
  const end = Math.min(a.length, Math.floor(to * wav.rate));
  for (let i = start; i < end; i++) sum += a[i] * a[i];
  return db(Math.sqrt(sum / Math.max(1, end - start)));
}
function crossings(wav, channel, from, to) {
  const a = wav.channels[channel];
  let count = 0;
  for (let i = Math.floor(from * wav.rate) + 1; i < Math.floor(to * wav.rate); i++)
    if (a[i - 1] < 0 !== a[i] < 0) count++;
  return count;
}

// ---- Plans ----------------------------------------------------------------------------------------

const Q = 960;
let version = 0;
const track = (id, extra = {}) => ({
  id,
  instrument: null,
  effects: [],
  volumeDb: 0,
  pan: 0,
  mute: false,
  solo: false,
  notes: [{ start: 0, length: Q * 4, pitch: 60, velocity: 100 }],
  controllers: [],
  lines: [],
  audio: [],
  ...extra,
});
const plan = (tracks) => ({
  version: ++version,
  ppq: Q,
  tempoBpm: 120,
  meter: { numerator: 4, denominator: 4 },
  loop: { enabled: false, start: 0, length: Q * 4 },
  tracks,
});
async function render(name, tracks) {
  send({ cmd: 'setPlan', plan: plan(tracks) });
  const file = `${dir}/verify-${name}.wav`;
  const result = await request({ cmd: 'render', start: 0, length: Q * 4, file });
  return { result, wav: readWav(file) };
}

const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
};

await sleep(400);

// 1. Plain: a held note sounds on both channels for the two seconds of the range.
{
  const { wav } = await render('plain', [track('t1')]);
  const l = rms(wav, 0, 0.2, 1.8);
  const r = rms(wav, 1, 0.2, 1.8);
  check('held note', l > -40 && Math.abs(l - r) < 0.5, `left ${l.toFixed(1)} dB, right ${r.toFixed(1)} dB at ${wav.rate} Hz`);
}

// 2. A volume line from -40 dB to 0 dB.
{
  const lines = [{ target: { kind: 'volume' }, points: [{ at: 0, value: -40 }, { at: Q * 4, value: 0 }] }];
  const { wav } = await render('volume-line', [track('t1', { lines })]);
  const early = rms(wav, 0, 0.1, 0.4);
  const late = rms(wav, 0, 1.6, 1.9);
  check('volume line', late - early > 20, `early ${early.toFixed(1)} dB, late ${late.toFixed(1)} dB`);
}

// 3. A step in a line holds its value until the next point.
{
  const lines = [{ target: { kind: 'volume' }, points: [{ at: 0, value: -40, shape: 'step' }, { at: Q * 2, value: 0 }] }];
  const { wav } = await render('volume-step', [track('t1', { lines })]);
  const before = rms(wav, 0, 0.6, 0.9);
  const after = rms(wav, 0, 1.1, 1.4);
  check('stepped line', after - before > 30, `before the step ${before.toFixed(1)} dB, after ${after.toFixed(1)} dB`);
}

// 4. Pan hard left.
{
  const { wav } = await render('pan', [track('t1', { pan: -1 })]);
  const l = rms(wav, 0, 0.2, 1.8);
  const r = rms(wav, 1, 0.2, 1.8);
  check('pan left', l > -40 && r < -100, `left ${l.toFixed(1)} dB, right ${r.toFixed(1)} dB`);
}

// 5. Mute, and solo.
{
  const muted = await render('mute', [track('t1', { mute: true })]);
  check('mute', muted.result.peakDb < -100, `peak ${muted.result.peakDb.toFixed(1)} dB`);
  const high = { notes: [{ start: 0, length: Q * 4, pitch: 84, velocity: 100 }] };
  const alone = await render('solo-alone', [track('t2', high)]);
  const soloed = await render('solo', [track('t1'), track('t2', { ...high, solo: true })]);
  const a = rms(alone.wav, 0, 0.2, 1.8);
  const b = rms(soloed.wav, 0, 0.2, 1.8);
  check('solo', Math.abs(a - b) < 0.5, `soloed track alone ${a.toFixed(1)} dB, with another track present ${b.toFixed(1)} dB`);
}

// 6. A sound file placed at beat 3, at -6 dB: a 440 Hz sine recorded at 44.1 kHz.
{
  const rate = 44100;
  const samples = rate;
  const wavBytes = Buffer.alloc(44 + samples * 2);
  wavBytes.write('RIFF', 0);
  wavBytes.writeUInt32LE(36 + samples * 2, 4);
  wavBytes.write('WAVEfmt ', 8);
  wavBytes.writeUInt32LE(16, 16);
  wavBytes.writeUInt16LE(1, 20);
  wavBytes.writeUInt16LE(1, 22);
  wavBytes.writeUInt32LE(rate, 24);
  wavBytes.writeUInt32LE(rate * 2, 28);
  wavBytes.writeUInt16LE(2, 32);
  wavBytes.writeUInt16LE(16, 34);
  wavBytes.write('data', 36);
  wavBytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wavBytes.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 0.5 * 32767), 44 + i * 2);
  writeFileSync(`${dir}/sine.wav`, wavBytes);

  const audio = [{ file: `${dir}/sine.wav`, start: Q * 2, length: Q * 2, offsetSec: 0, gainDb: -6 }];
  const { wav } = await render('audio', [track('t1', { notes: [], audio })]);
  const before = rms(wav, 0, 0.1, 0.9);
  const during = rms(wav, 0, 1.2, 1.8);
  const zero = crossings(wav, 0, 1.2, 1.7);
  check('sound file: placed in time', before < -100, `before it starts ${before.toFixed(1)} dB`);
  check('sound file: level', Math.abs(during - -15.05) < 1, `${during.toFixed(1)} dB (expected -15.1)`);
  check('sound file: pitch kept across sample rates', Math.abs(zero - 440) <= 4, `${zero} zero crossings in half a second (expected 440)`);
}

// 7. A plugin, with a line on one of its parameters sent before the plugin has loaded.
if (!existsSync(pluginPath)) console.log(`SKIP  plugin checks: ${pluginPath} is not installed`);
else {
  const slot = { slot: 's1', format: 'VST3', uid: pluginPath, params: {}, bypass: false };
  const lines = [{ target: { kind: 'param', slot: 's1', param: '1' }, points: [{ at: 0, value: 0.1 }, { at: Q * 4, value: 0.9 }] }];
  send({ cmd: 'setPlan', plan: plan([track('t1', { instrument: slot, lines })]) });
  const ready = await until('slot:s1:ready', 60000);
  check('plugin loads', !!ready, ready ? 'ready' : 'not ready after 60 s');
  if (ready) {
    await sleep(500);
    const before = (await request({ cmd: 'getParams', slot: 's1' })).params.find((p) => p.id === '1');
    const result = await request({ cmd: 'render', start: 0, length: Q * 4, file: `${dir}/verify-plugin.wav` });
    // The engine applies lines at the playhead, stopped or not: read the value with the playhead at the line's end.
    send({ cmd: 'seek', ticks: Q * 4 });
    await sleep(200);
    const after = (await request({ cmd: 'getParams', slot: 's1' })).params.find((p) => p.id === '1');
    send({ cmd: 'seek', ticks: 0 });
    check('plugin sounds', result.peakDb > -60, `peak ${result.peakDb.toFixed(1)} dB`);
    check('line moves a plugin parameter', Math.abs(after.value - 0.9) < 0.02, `"${after.name}" ${before.value.toFixed(3)} → ${after.value.toFixed(3)} (line ends at 0.9)`);

    // A value set through the plan.
    send({ cmd: 'setPlan', plan: plan([track('t1', { instrument: { ...slot, params: { 2: 0.25 } } })]) });
    await sleep(300);
    const set = (await request({ cmd: 'getParams', slot: 's1' })).params.find((p) => p.id === '2');
    check('plan sets a plugin parameter', Math.abs(set.value - 0.25) < 0.02, `"${set.name}" = ${set.value.toFixed(3)}`);

    // State out and back in: a new slot loaded with the saved state has the same value.
    const state = (await request({ cmd: 'getState', slot: 's1' })).state;
    send({ cmd: 'setPlan', plan: plan([track('t1', { instrument: { ...slot, slot: 's2', state } })]) });
    const again = await until('slot:s2:ready', 60000);
    if (again) {
      await sleep(500);
      const restored = (await request({ cmd: 'getParams', slot: 's2' })).params.find((p) => p.id === '2');
      check('state restores a plugin', Math.abs(restored.value - 0.25) < 0.02, `"${restored.name}" = ${restored.value.toFixed(3)} after reload`);
    } else check('state restores a plugin', false, 'second slot not ready');
  }
}

// 8. Real time, silently: play, swap plans while playing, stop. It must not crash or stall.
{
  send({ cmd: 'setPlan', plan: plan([track('t1', { volumeDb: -60 })]) });
  send({ cmd: 'play' });
  for (let i = 0; i < 20; i++) {
    await sleep(50);
    send({ cmd: 'setPlan', plan: plan([track('t1', { volumeDb: -60, notes: [{ start: 0, length: Q * 4, pitch: 60 + (i % 5), velocity: 90 }] })]) });
  }
  send({ cmd: 'stop' });
  await sleep(200);
  check('plan swaps while playing', child.exitCode === null, 'engine still running after 20 swaps');
}

if (errors.length) console.log('engine errors:', errors);
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
send({ cmd: 'quit' });
await sleep(1200);
child.kill();
process.exit(results.every(Boolean) ? 0 : 1);
