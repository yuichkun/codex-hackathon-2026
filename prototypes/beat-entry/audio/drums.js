(() => {
  'use strict';

  const scriptURL = document.currentScript?.src;
  const sampleRoot = scriptURL ? new URL('./', scriptURL) : new URL('audio/', document.baseURI);
  const voices = new Map([[36, 'kick.wav'], [38, 'snare.wav'], [42, 'hat.wav']].map(
    ([note, file]) => [note, { file, defaultBuffer: null, replacement: null, loading: null, revision: 0 }]
  ));
  const pending = [];
  let context = null;
  let enabling = 0;
  let enabled = false;

  function audioContext() {
    if (!context) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw new Error('Web Audio is unavailable');
      context = new Context();
      context.addEventListener('statechange', flush);
    }
    return context;
  }

  function decode(data) {
    return new Promise((resolve, reject) => {
      audioContext().decodeAudioData(data, resolve, reject);
    });
  }

  function loadDefault(voice) {
    if (voice.defaultBuffer) return Promise.resolve();
    if (!voice.loading) {
      voice.loading = (async () => {
        const response = await fetch(new URL(voice.file, sampleRoot));
        if (!response.ok) throw new Error('Could not load ' + voice.file + ' (HTTP ' + response.status + ')');
        // Keep the shipped sound available even if a replacement wins during kit loading.
        voice.defaultBuffer = await decode(await response.arrayBuffer());
      })().catch(error => {
        if (!voice.replacement) throw error;
      }).finally(() => {
        voice.loading = null;
      });
    }
    return voice.loading;
  }

  function play(voice, velocity, time) {
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = voice.replacement?.buffer ?? voice.defaultBuffer;
    gain.gain.value = velocity / 127;
    source.connect(gain);
    gain.connect(context.destination);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    source.start(Math.max(context.currentTime, time));
    return source;
  }

  function flush() {
    if (!enabled || context.state !== 'running' || !pending.length) return;
    const start = context.currentTime;
    const firstArrival = pending[0].arrival;
    for (const event of pending.splice(0)) {
      // Keep the rhythm of live hits received while the initial kit was decoding.
      const time = event.when ?? (start + (event.arrival - firstArrival) / 1000);
      play(event.voice, event.velocity, time);
    }
  }

  // Call from a user gesture. The resolved context exposes the audio clock.
  async function enableAudio() {
    const ctx = audioContext();
    enabling++;
    try {
      const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume();
      await Promise.all([resumed, ...Array.from(voices.values(), loadDefault)]);
      enabled = true;
      flush();
      return ctx;
    } finally {
      enabling--;
      if (!enabled && !enabling) pending.length = 0;
    }
  }

  // Controllers may use any channel. Drum samples play to their natural end.
  function send(bytes, when) {
    if (!bytes || bytes.length !== 3) return false;
    const status = bytes[0];
    if (!Number.isInteger(status) || status < 0x90 || status > 0x9f) return false;
    const voice = voices.get(bytes[1]);
    const velocity = bytes[2];
    if (!voice || !Number.isInteger(velocity) || velocity < 1 || velocity > 127) return false;
    if (when !== undefined && (!Number.isFinite(when) || when < 0)) return false;
    if (!enabled && !enabling) return false;

    if (enabled && context.state === 'running') {
      play(voice, velocity, when ?? context.currentTime);
    } else {
      // Bound the backlog if a device streams MIDI before the browser unlocks audio.
      if (pending.length >= 256) return false;
      pending.push({ voice, velocity, when, arrival: performance.now() });
    }
    return true;
  }

  async function setSample(note, sample) {
    const voice = voices.get(note);
    if (!voice) throw new RangeError('Unsupported drum note: ' + note);
    const revision = ++voice.revision;
    let buffer;
    if (typeof AudioBuffer !== 'undefined' && sample instanceof AudioBuffer) {
      buffer = sample;
    } else if (sample instanceof ArrayBuffer) {
      // decodeAudioData may detach its input. Keep the caller's buffer usable.
      buffer = await decode(sample.slice(0));
    } else if (sample instanceof Blob) {
      buffer = await decode(await sample.arrayBuffer());
    } else {
      throw new TypeError('Expected a File, ArrayBuffer, or AudioBuffer');
    }
    if (revision !== voice.revision) return false;
    const previous = voice.replacement;
    const id = Symbol();
    voice.replacement = { id, buffer };
    function undo() {
      if (voice.replacement?.id !== id) return false;
      // A decode started before undo must not overwrite the restored sound.
      voice.revision++;
      voice.replacement = previous;
      return true;
    }
    window.dispatchEvent(new CustomEvent('beat-entry:sample-replaced', { detail: { note, undo } }));
    return true;
  }

  // A transport owns these scheduled voices and can cancel them on stop or live edits.
  function schedule(note, velocity, time) {
    const voice = voices.get(note);
    if (!enabled || context.state !== 'running' || !voice || !Number.isInteger(velocity)
        || velocity < 1 || velocity > 127 || !Number.isFinite(time)) return null;
    return play(voice, velocity, time);
  }

  window.beatDrums = { enableAudio, send, setSample, schedule };
})();
