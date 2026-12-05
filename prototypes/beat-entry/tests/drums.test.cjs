const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const script = readFileSync(require.resolve('../audio/drums.js'), 'utf8');

class AudioBuffer {}

const response = data => ({ ok: true, arrayBuffer: async () => data });

function setup(fetch = async url => response(url.pathname)) {
  const sources = [];
  const destination = {};
  const context = new EventTarget();
  function node() {
    return { connect(target) { this.target = target; }, disconnect() {} };
  }
  Object.assign(context, {
    state: 'running',
    currentTime: 0,
    destination,
    createBufferSource() {
      const source = { ...node(), start(time) { this.time = time; sources.push(this); } };
      return source;
    },
    createGain() { return { ...node(), gain: { value: 1 } }; },
    createWaveShaper: node,
    async decodeAudioData(data) { return data; },
    async resume() { this.state = 'running'; }
  });
  const window = new EventTarget();
  window.AudioContext = function () { return context; };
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
  for (const sign of [1, -1]) {
    const peak = sign * mixedPeak([sign * 0.9, sign * 0.85, sign * 0.6]);
    assert.ok(peak > 0.85 && peak < 1);
  }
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
