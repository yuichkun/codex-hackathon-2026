const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const script = readFileSync(require.resolve('../audio/drums.js'), 'utf8');
const kitScript = readFileSync(require.resolve('../kit.js'), 'utf8');

function setup() {
  const fetches = [];
  function fetch(url) { fetches.push(url); throw new Error('Unexpected network request'); }
  const sources = [];
  const destination = {};
  const context = new EventTarget();
  function node() {
    return { connect(target) { this.target = target; }, disconnect() { this.disconnected = true; } };
  }
  Object.assign(context, {
    state: 'running',
    currentTime: 0,
    sampleRate: 48000,
    destination,
    createBufferSource() {
      const source = { ...node(), start(time, ...trim) { this.time = time; this.trim = trim; sources.push(this); } };
      return source;
    },
    createGain() {
      return { ...node(), gain: {
        value: 1,
        setValueAtTime(value, time) { this.start = [value, time]; },
        linearRampToValueAtTime(value, time) { this.end = [value, time]; }
      } };
    },
    createBiquadFilter() { return { ...node(), frequency: { value: 0 }, gain: { value: 0 } }; },
    createWaveShaper: node,
    async decodeAudioData(data) { return decodedSample(data); },
    async resume() { this.state = 'running'; }
  });
  const window = new EventTarget();
  window.AudioContext = function () { return context; };
  runInNewContext(kitScript, { window });
  runInNewContext(script, {
    window, performance, fetch, ArrayBuffer, CustomEvent
  });
  return { drums: window.beatDrums, sources, context, window, fetches };
}

function kitEntries(label, marker = 1) {
  return [51, 46, 42, 50, 45, 39, 38, 36].map(note => ({
    note, name: label + note, bytes: Uint8Array.of(marker, note).buffer, start: .25, end: .75, volume: .6
  }));
}

function decodedSample(bytes) {
  return { marker: new Uint8Array(bytes)[0], note: new Uint8Array(bytes)[1], duration: 2 };
}

test('a missing kit cannot enable or schedule audio and failed startup MIDI never leaks to a later kit', async () => {
  const { drums, window, context, sources, fetches } = setup();
  assert.equal(drums.setSample, undefined);
  assert.equal(drums.send([0x99, 38, 40]), false);
  assert.equal(drums.schedule(38, 40, 0), null);
  await assert.rejects(drums.prepareKit(), /Import the Notorious kit/);
  let finish;
  window.beatLocalKitReady = new Promise(resolve => { finish = resolve; });
  context.state = 'suspended';
  const unlocking = drums.enableAudio();
  assert.equal(context.state, 'running', 'resume starts within the user gesture');
  drums.send([0x99, 38, 23]);
  finish();
  await assert.rejects(unlocking, /Import the Notorious kit/);
  assert.equal(drums.send([0x99, 38, 24]), false);
  context.decodeAudioData = async () => { throw new Error('invalid audio'); };
  await assert.rejects(drums.setKit(kitEntries('broken')), /invalid audio/);
  await assert.rejects(drums.enableAudio(), /Import the Notorious kit/);
  assert.equal(drums.schedule(38, 1, 1), null);
  context.decodeAudioData = async bytes => decodedSample(bytes);
  await drums.setKit(kitEntries('valid'));
  assert.equal(drums.send([0x99, 38, 25]), false, 'an import alone does not unlock playback');
  await drums.enableAudio();
  assert.equal(sources.length, 0);
  assert.deepEqual(fetches, []);
});

test('a saved kit restored on reload supplies every MIDI velocity and scheduled voice without fetching WAVs', async () => {
  const { drums, window, context, sources, fetches } = setup();
  let restored;
  window.beatLocalKitReady = new Promise(resolve => { restored = resolve; });
  const events = [];
  window.addEventListener('beat-entry:kit-loaded', e => { events.push(e.detail.names); });
  context.state = 'suspended';
  const first = drums.enableAudio(), concurrent = drums.enableAudio();
  assert.equal(context.state, 'running');
  assert.equal(drums.send([0x99, 38, 31]), true);
  assert.equal(drums.send([0x99, 42, 16]), true);
  assert.equal(sources.length, 0);
  const entries = kitEntries('Restored ');
  assert.equal(await drums.setKit(entries), true);
  restored();
  await Promise.all([first, concurrent]);
  assert.equal(events.length, 1);
  assert.deepEqual(Array.from(events[0], ([n, name]) => [n, name]), entries.map(e => [e.note, e.name]));
  assert.deepEqual(sources.map(h => h.buffer.note), [38, 42], 'queued MIDI is flushed once');
  for (const entry of entries) {
    const { note, volume } = entry;
    assert.equal(entry.bytes.byteLength, 2, 'caller-owned bytes are retained for local persistence');
    const reference = drums.schedule(note, 1, .125);
    for (const velocity of [1, 63, 64, 127]) {
      assert.equal(drums.send(Uint8Array.of(0x92, note, velocity), .25), true);
      const midi = sources.at(-1);
      const scheduled = drums.schedule(note, velocity, .25);
      for (const hit of [midi, scheduled]) {
        assert.equal(hit.buffer, reference.buffer);
        assert.equal(hit.buffer.note, note);
        assert.deepEqual(hit.trim, [.5, 1]);
        assert.equal(hit.time, .25);
        assert.equal(hit.target.gain.value, velocity / (127 * 4) * volume);
      }
    }
  }
  assert.equal(drums.send([0x99, 42, 0]), false);
  assert.equal(drums.send([0x89, 42, 64]), false);
  assert.equal(drums.send([0x99, 1, 64]), false);
  assert.deepEqual(fetches, []);
});

test('MIDI hits during an audio interruption stay silent after resume', async () => {
  const { drums, context, sources } = setup();
  await drums.setKit(kitEntries('Verified'));
  await drums.enableAudio();
  context.state = 'suspended';
  assert.equal(drums.send([0x99, 36, 127]), false);
  assert.equal(drums.schedule(36, 127, 1), null);
  await drums.enableAudio();
  assert.equal(sources.length, 0);
  assert.ok(drums.send([0x99, 36, 32]));
  assert.equal(sources.length, 1);
});

test('coincident notes share an output ceiling and quiet samples retain their level', async () => {
  const { drums, sources, context } = setup();
  await drums.setKit(kitEntries('Test').map(entry => ({ ...entry, volume: 1 })));
  await drums.enableAudio();
  for (const note of [36, 38, 42]) drums.schedule(note, 127, 1);
  const gains = sources.map(source => source.target);
  const shaper = gains[0].target;
  assert.ok(gains.every(gain => gain.target === shaper));
  assert.equal(shaper.target, context.destination);
  // Sample the Web Audio waveshaper lookup at the summed voice levels.
  function mixedPeak(levels) {
    const value = levels.reduce((sum, level, i) => sum + level * gains[i].gain.value, 0);
    const index = (Math.min(1, Math.max(-1, value)) + 1) * (shaper.curve.length - 1) / 2;
    const left = Math.floor(index);
    const right = Math.ceil(index);
    return shaper.curve[left] + (shaper.curve[right] - shaper.curve[left]) * (index - left);
  }
  assert.ok(Math.abs(mixedPeak([0.42, 0.18, 0.05]) - 0.65) < 0.000001);
  assert.ok(Math.abs(mixedPeak([0.8, 0, 0]) - 0.8) < 0.000001);
  for (const sign of [1, -1]) {
    const peak = sign * mixedPeak([sign * 0.9, sign * 0.85, sign * 0.6]);
    assert.ok(peak > 0.81 && peak < 0.85);
  }
});

test('hit tone shapes the existing sample at its scheduled time and leaves neutral playback dry', async () => {
  const { drums } = setup();
  await drums.setKit(kitEntries('Test'));
  await drums.enableAudio();
  const soft = drums.schedule(38, 127, 1, 0);
  const neutral = drums.schedule(38, 127, 1, 0.5);
  const hard = drums.schedule(38, 127, 1, 1);
  const legacy = drums.schedule(38, 127, 1);
  for (const hit of [soft, neutral, hard, legacy]) {
    assert.equal(hit.buffer, neutral.buffer);
    assert.equal(hit.time, 1);
  }
  assert.equal(soft.target.type, 'highshelf');
  assert.equal(hard.target.type, 'highshelf');
  assert.equal(soft.target.frequency.value, hard.target.frequency.value);
  assert.ok(soft.target.gain.value < 0 && hard.target.gain.value > 0);
  const envelope = soft.target.target.gain;
  assert.equal(envelope.start[1], 1);
  assert.ok(envelope.start[0] < envelope.end[0] && envelope.end[1] > 1);
  assert.equal(envelope.end[0], neutral.target.gain.value);
  const output = neutral.target.target;
  assert.equal(legacy.target.target, output);
  assert.equal(soft.target.target.target, output);
  assert.equal(hard.target.target.target, output);
  soft.onended();
  assert.ok(soft.disconnected && soft.target.disconnected && soft.target.target.disconnected);
});

test('a malformed or partially undecodable import leaves all eight current lanes intact', async () => {
  const { drums, context, window } = setup();
  const bad = new Error('unreadable WAV');
  let events = 0, decodes = 0;
  window.addEventListener('beat-entry:kit-loaded', () => { events++; });
  context.decodeAudioData = async bytes => {
    decodes++;
    const sample = decodedSample(bytes);
    if (sample.marker === 2 && sample.note === 39) throw bad;
    return sample;
  };
  await drums.setKit(kitEntries('first', 1));
  await drums.enableAudio();
  for (const change of [a => a.pop(), a => { a[1] = a[0]; },
    a => { a[0].end = .1; }, a => { a[0].volume = -1; }, a => { a[0].bytes = new ArrayBuffer(0); }]) {
    const entries = kitEntries('bad', 2);
    change(entries);
    await assert.rejects(drums.setKit(entries));
  }
  assert.equal(decodes, 8);
  await assert.rejects(drums.setKit(kitEntries('bad', 2)), error => error === bad);
  for (const e of kitEntries('read')) assert.equal(drums.schedule(e.note, 1, 0).buffer.marker, 1);
  assert.equal(events, 1);
});

test('the last complete import wins an overlapping decode without changing ringing sources', async () => {
  const { drums, context, window } = setup();
  await drums.setKit(kitEntries('first', 1));
  await drums.enableAudio();
  const ringing = drums.schedule(38, 96, 0);
  let release;
  context.decodeAudioData = bytes => {
    const sample = decodedSample(bytes);
    if (sample.marker === 2 && sample.note === 38) {
      return new Promise(resolve => { release = () => resolve(sample); });
    }
    return Promise.resolve(sample);
  };
  const announced = [];
  window.addEventListener('beat-entry:kit-loaded', e => { announced.push(e.detail.names.get(38)); });
  const old = drums.setKit(kitEntries('old', 2));
  assert.ok(await drums.setKit(kitEntries('new', 3)));
  release();
  assert.equal(await old, false);
  assert.deepEqual(announced, ['new38']);
  assert.equal(ringing.buffer.marker, 1);
  assert.equal(drums.schedule(38, 1, .3).buffer.marker, 3);
});
