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
      const source = { ...node(), start(time) { this.time = time; sources.push(this); } };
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
