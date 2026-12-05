(() => {
  'use strict';

  const lanes = new Map(window.beatKit.map(({ note, shelfHz }) => [note, shelfHz]));
  const mixRange = 4;
  const pending = [];
  let context, output;
  let enabling = null;
  let enabled = false;
  let importedKit = null;
  let kitRevision = 0;

  function audioContext() {
    if (!context) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw new Error('Web Audio is unavailable');
      context = new Context();
      // Mix before limiting so a quiet hit stays linear, including its velocity.
      // The shaper input covers four full-scale voices in either direction.
      output = context.createWaveShaper();
      // Leave space for intersample peaks when the device resamples bright cymbals.
      const linearPeak = 0.81;
      const ceiling = 0.85;
      const knee = ceiling - linearPeak;
      const curve = new Float32Array(1025);
      for (let i = 0; i < curve.length; i++) {
        const level = mixRange * (2 * i / (curve.length - 1) - 1);
        const excess = Math.max(0, Math.abs(level) - linearPeak);
        curve[i] = excess === 0 ? level : Math.sign(level) * (ceiling - knee / (1 + excess / knee));
      }
      output.curve = curve;
      output.connect(context.destination);
    }
    return context;
  }

  function play(sample, velocity, time, tone) {
    const source = context.createBufferSource();
    const gain = context.createGain();
    const start = Math.max(context.currentTime, time);
    const level = velocity / (127 * mixRange) * sample.volume;
    const colour = Number.isFinite(tone) ? 2 * Math.min(1, Math.max(0, tone)) - 1 : 0;
    source.buffer = sample.buffer;
    gain.gain.value = level;
    let shelf;
    if (colour !== 0) {
      // Shape this strike without changing the sample or the other ringing voices.
      shelf = context.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = Math.min(sample.shelfHz, context.sampleRate * 0.45);
      shelf.gain.value = colour * (colour < 0 ? 12 : 6);
      if (colour < 0) {
        gain.gain.setValueAtTime(level * (1 + 0.85 * colour), start);
        gain.gain.linearRampToValueAtTime(level, start - colour * 0.006);
      }
      source.connect(shelf);
      shelf.connect(gain);
    } else {
      source.connect(gain);
    }
    gain.connect(output);
    source.onended = () => {
      source.disconnect();
      shelf?.disconnect();
      gain.disconnect();
    };
    source.start(start, sample.offset, sample.duration);
    return source;
  }

  async function prepareKit() {
    if (!importedKit && window.beatLocalKitReady) await window.beatLocalKitReady;
    if (!importedKit) throw new Error('Import the Notorious kit before playback.');
  }

  // Resume within the user gesture, even when the saved kit is still decoding.
  async function enableAudio() {
    if (enabling) return enabling;
    const ctx = audioContext();
    const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume();
    enabling = Promise.all([resumed, prepareKit()]).then(() => {
      if (ctx.state !== 'running') throw new Error('Audio is suspended.');
      enabled = true;
      if (pending.length) {
        const start = ctx.currentTime;
        const first = pending[0].arrival;
        for (const hit of pending) {
          play(importedKit.get(hit.note), hit.velocity, hit.when ?? (start + (hit.arrival - first) / 1000));
        }
      }
      return ctx;
    }).finally(() => {
      pending.length = 0;
      enabling = null;
    });
    return enabling;
  }

  // MIDI Note On is accepted on every channel; late input during a suspension is dropped.
  function send(bytes, when) {
    if (!bytes || bytes.length !== 3) return false;
    const status = bytes[0], note = bytes[1], velocity = bytes[2];
    if (!Number.isInteger(status) || status < 0x90 || status > 0x9f || !lanes.has(note) ||
        !Number.isInteger(velocity) || velocity < 1 || velocity > 127) return false;
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) return false;
    if (enabled) {
      if (context.state !== 'running') return false;
      play(importedKit.get(note), velocity, when ?? context.currentTime);
    } else {
      if (!enabling || (!importedKit && !window.beatLocalKitReady) || pending.length >= 256) return false;
      pending.push({ note, velocity, when, arrival: performance.now() });
    }
    return true;
  }

  async function setKit(entries) {
    const revision = ++kitRevision;
    if (!Array.isArray(entries) || entries.length !== lanes.size) throw new TypeError('Expected one sample per drum lane');
    const names = new Map();
    for (const entry of entries) {
      if (!entry || !lanes.has(entry.note) || names.has(entry.note)) throw new RangeError('Invalid or duplicate drum lane');
      const { name, bytes, start, end, volume } = entry;
      if (typeof name !== 'string' || !name.trim() || !(bytes instanceof ArrayBuffer) || !bytes.byteLength)
        throw new TypeError('Each lane needs a name and audio bytes');
      if (![start, end, volume].every(Number.isFinite) || start < 0 || end > 1 || start >= end ||
          volume < 0 || !Number.isFinite(Math.fround(volume))) throw new RangeError('Invalid sample trim or volume');
      names.set(entry.note, name);
    }
    let decoded;
    try {
      // decodeAudioData may detach its input. The caller keeps its original bytes for saving locally.
      const ctx = audioContext();
      decoded = await Promise.all(entries.map(async ({ note, bytes, start, end, volume }) => {
        const buffer = await ctx.decodeAudioData(bytes.slice(0));
        if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw new RangeError('Empty decoded sample');
        return [note, { buffer, shelfHz: lanes.get(note), offset: start * buffer.duration, duration: (end - start) * buffer.duration, volume }];
      }));
    } catch (error) {
      if (revision !== kitRevision) return false;
      throw error;
    }
    if (revision !== kitRevision) return false;
    importedKit = new Map(decoded);
    window.dispatchEvent(new CustomEvent('beat-entry:kit-loaded', { detail: { names } }));
    return true;
  }

  // A transport owns these scheduled voices and can cancel them on stop or live edits.
  function schedule(note, velocity, time, tone) {
    const sample = importedKit?.get(note);
    if (!enabled || context.state !== 'running' || !sample || !Number.isInteger(velocity)
        || velocity < 1 || velocity > 127 || !Number.isFinite(time)) return null;
    return play(sample, velocity, time, tone);
  }

  window.beatDrums = { prepareKit, enableAudio, send, setKit, schedule };
})();
