const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const script = readFileSync(require.resolve('../audio/drums.js'), 'utf8');
const kitScript = readFileSync(require.resolve('../kit.js'), 'utf8');

class AudioBuffer {}

const response = data => ({ ok: true, arrayBuffer: async () => data });

function setup(fetch = async url => response(url.pathname)) {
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
    async decodeAudioData(data) { return data; },
    async resume() { this.state = 'running'; }
  });
  const window = new EventTarget();
  window.AudioContext = function () { return context; };
  runInNewContext(kitScript, { window });
  runInNewContext(script, {
    window, document: { baseURI: 'http://localhost/' }, URL, performance, fetch, AudioBuffer, ArrayBuffer, CustomEvent
  });
  return { drums: window.beatDrums, sources, context, window };
}

test('initial loading preserves a hit, but an interrupted live session does not replay late notes', async () => {
  const { drums, sources, context } = setup();
  const loading = drums.enableAudio();
  assert.equal(drums.send([0x99, 36, 100]), true);
  await loading;
  assert.equal(sources.length, 1);

  context.state = 'suspended';
  assert.equal(drums.send([0x99, 38, 100]), false);
  await drums.enableAudio();
  context.dispatchEvent(new Event('statechange'));
  assert.equal(sources.length, 1);
  assert.equal(drums.send([0x99, 42, 100]), true);
  assert.equal(sources.at(-1).buffer, '/audio/hat.wav');
});

test('all eight kit notes play their bundled WAV over MIDI and allow independent replacement', async () => {
  const { drums, sources } = setup();
  const sounds = [[36, 'kick'], [38, 'snare'], [39, 'clap'], [42, 'hat'],
    [45, 'low-tom'], [46, 'open-hat'], [50, 'high-tom'], [51, 'ride']];
  await drums.enableAudio();
  for (const [note, name] of sounds) {
    const wav = readFileSync(require.resolve('../audio/' + name + '.wav'));
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.ok(wav.length > 4096);
    assert.equal(drums.send([0x99, note, 83]), true);
    assert.equal(sources.at(-1).buffer, '/audio/' + name + '.wav');
    const own = new AudioBuffer();
    await drums.setSample(note, own);
    assert.equal(drums.schedule(note, 96, 0.125, 1).buffer, own);
  }
  assert.equal(drums.send([0x99, 37, 83]), false);
});

test('the two quiet layers keep their scheduled times and linear velocity through the switch and Undo', async () => {
  const { drums, sources, window } = setup();
  let undo;
  window.addEventListener('beat-entry:sample-replaced', e => { if (e.detail.undo) undo = e.detail.undo; });
  await drums.enableAudio();
  for (const [note, name] of [[38, 'snare'], [42, 'hat']]) {
    const soft = '/audio/soft-' + name + '.wav', normal = '/audio/' + name + '.wav';
    const take = readFileSync(require.resolve('..' + soft));
    assert.equal(take.toString('ascii', 8, 12), 'WAVE');
    assert.ok(take.length > 4096 && !take.equals(readFileSync(require.resolve('..' + normal))));
    const ghost = drums.schedule(note, 63, .125);
    const accent = drums.schedule(note, 64, .1875);
    assert.deepEqual([ghost.buffer, ghost.time, accent.buffer, accent.time], [soft, .125, normal, .1875]);
    assert.equal(ghost.target.gain.value / accent.target.gain.value, 63 / 64);
    const own = new AudioBuffer();
    await drums.setSample(note, own);
    for (const velocity of [1,127]) {
      assert.ok(drums.send([0x99, note, velocity], .25));
      assert.equal(sources.at(-1).buffer, own);
    }
    assert.ok(undo());
    assert.equal(drums.schedule(note, 1, .3).buffer, soft);
    assert.equal(drums.schedule(note, 127, .3).buffer, normal);
  }
  assert.equal(drums.schedule(39, 1, .4).buffer, '/audio/clap.wav');
});

test('an unavailable or pending quiet layer leaves its normal sample playable', async () => {
  let release, tries = 0;
  const { drums } = setup(async url => {
    if (url.pathname.endsWith('/soft-snare.wav')) throw new Error('offline');
    if (url.pathname.endsWith('/soft-hat.wav')) {
      tries++;
      return new Promise(resolve => { release = () => resolve(response(url.pathname)); });
    }
    return response(url.pathname);
  });
  await drums.enableAudio();
  assert.equal(drums.schedule(38, 24, 1).buffer, '/audio/snare.wav');
  assert.equal(drums.schedule(42, 24, 1).buffer, '/audio/hat.wav');
  await drums.enableAudio();
  assert.equal(tries, 1);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drums.schedule(42, 24, 2).buffer, '/audio/soft-hat.wav');
  assert.equal(drums.schedule(38, 24, 2).buffer, '/audio/snare.wav');
});

test('coincident notes share an output ceiling and quiet samples retain their level', async () => {
  const { drums, sources, context } = setup();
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
  const sample = new AudioBuffer();
  await drums.enableAudio();
  await drums.setSample(38, sample);
  const soft = drums.schedule(38, 127, 1, 0);
  const neutral = drums.schedule(38, 127, 1, 0.5);
  const hard = drums.schedule(38, 127, 1, 1);
  const legacy = drums.schedule(38, 127, 1);
  for (const hit of [soft, neutral, hard, legacy]) {
    assert.equal(hit.buffer, sample);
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

test('undoing the sound that covered a failed kit load retries the default without a silent voice', async () => {
  let attempts = 0;
  let restoreDefault;
  const { drums, window } = setup(async url => {
    if (!url.pathname.endsWith('kick.wav')) return response(url.pathname);
    attempts++;
    if (attempts === 1) return { ok: false, status: 503 };
    return new Promise(resolve => { restoreDefault = () => resolve(response('bundled kick')); });
  });
  const changes = [];
  window.addEventListener('beat-entry:sample-replaced', event => { changes.push(event.detail); });
  const replacement = new AudioBuffer();
  await drums.setSample(36, replacement);
  await drums.enableAudio();
  const voice = () => drums.schedule(36, 100, 0).buffer;
  assert.equal(voice(), replacement);
  assert.equal(changes[0].undo(), true);
  assert.equal(attempts, 2);
  assert.equal(voice(), replacement);
  restoreDefault();
  // Advance past the fetch and decode promise chain without re-enabling the kit.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(voice(), 'bundled kick');
  assert.equal(changes.length, 2);
  assert.equal(changes[1].note, 36);
  assert.equal(changes[1].undo, undefined);
});

test('an invalid sample rejects once and a subsequent replacement succeeds', async () => {
  const { drums, context, window } = setup();
  let changed = 0;
  window.addEventListener('beat-entry:sample-replaced', () => changed++);
  context.decodeAudioData = async (data, onSuccess, onError) => {
    if (data.byteLength === 0) {
      const error = new DOMException('Unable to decode audio data', 'EncodingError');
      onError?.(error);
      throw error;
    }
    onSuccess?.(data);
    return data;
  };
  await assert.rejects(drums.setSample(36, new ArrayBuffer(0)), { name: 'EncodingError' });
  assert.equal(changed, 0);
  assert.equal(await drums.setSample(36, new ArrayBuffer(1)), true);
  assert.equal(changed, 1);
});

function kitEntries(label, marker = 1) {
  return [51, 46, 42, 50, 45, 39, 38, 36].map(note => ({
    note, name: label + note, bytes: Uint8Array.of(marker, note).buffer, start: .25, end: .75, volume: .6
  }));
}

function decodedSample(bytes) {
  return { marker: new Uint8Array(bytes)[0], note: new Uint8Array(bytes)[1], duration: 2 };
}

test('startup unlock waits for the local kit, applies trim and volume to queued MIDI, and skips stock fetches', async () => {
  let fetches = 0;
  const { drums, window, context, sources } = setup(async () => { fetches++; throw new Error('offline'); });
  context.state = 'suspended';
  context.decodeAudioData = async bytes => decodedSample(bytes);
  let restored;
  window.beatLocalKitReady = new Promise(resolve => { restored = resolve; });
  const kits = [], singles = [];
  window.addEventListener('beat-entry:kit-loaded', e => { kits.push(e.detail.names); });
  window.addEventListener('beat-entry:sample-replaced', e => { singles.push(e.detail.undo); });
  const loading = drums.enableAudio();
  assert.equal(context.state, 'running', 'resume starts within the user gesture');
  assert.ok(drums.send([0x99, 38, 32]));
  const entries = kitEntries('Local ');
  assert.ok(await drums.setKit(entries));
  assert.equal(kits.length, 1);
  assert.deepEqual(Array.from(kits[0], ([note, name]) => [note, name]), entries.map(e => [e.note, e.name]));
  assert.equal(singles.length, 0);
  restored();
  await loading;
  const ghost = sources[0];
  assert.equal(ghost.buffer.note, 38);
  assert.deepEqual(ghost.trim, [.5, 1]);
  assert.equal(ghost.target.gain.value, 32 * .6 / (127 * 4));
  assert.equal(fetches, 0);
  for (const e of entries) {
    assert.equal(e.bytes.byteLength, 2, 'caller-owned bytes can still be saved');
    assert.equal(drums.schedule(e.note, 1, .15).buffer.note, e.note);
  }

  const single = new AudioBuffer();
  await drums.setSample(38, single);
  let hit = drums.schedule(38, 32, .25);
  assert.equal(hit.buffer, single);
  assert.deepEqual(hit.trim, []);
  assert.equal(hit.target.gain.value, 32 / (127 * 4));
  assert.ok(singles[0]());
  hit = drums.schedule(38, 32, .25);
  assert.equal(hit.buffer, ghost.buffer);
  assert.deepEqual(hit.trim, [.5, 1]);
  assert.equal(fetches, 0, 'Undo restores the imported base');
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

test('the latest complete kit wins and a stalled stock preload cannot hold it up', async () => {
  const { drums, context, window } = setup(() => new Promise(() => {}));
  const enabled = drums.enableAudio();
  let releaseOld, releaseSingle;
  context.decodeAudioData = bytes => {
    const sample = decodedSample(bytes);
    if (sample.marker === 1 && sample.note === 38)
      return new Promise(resolve => { releaseOld = () => resolve(sample); });
    if (sample.marker === 3) return new Promise(resolve => { releaseSingle = () => resolve(sample); });
    return Promise.resolve(sample);
  };
  const announced = [];
  window.addEventListener('beat-entry:kit-loaded', e => { announced.push(e.detail.names.get(38)); });
  const staleSingle = drums.setSample(38, Uint8Array.of(3, 38).buffer);
  const old = drums.setKit(kitEntries('old', 1));
  assert.ok(await drums.setKit(kitEntries('new', 2)));
  await enabled;
  releaseOld();
  releaseSingle();
  assert.equal(await old, false);
  assert.equal(await staleSingle, false);
  assert.deepEqual(announced, ['new38']);
  assert.equal(drums.schedule(38, 127, 0).buffer.marker, 2);
});
