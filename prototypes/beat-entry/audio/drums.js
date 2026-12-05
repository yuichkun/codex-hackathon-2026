(() => {
  'use strict';

  const scriptURL = document.currentScript?.src;
  const sampleRoot = scriptURL ? new URL('./', scriptURL) : new URL('audio/', document.baseURI);
  const voices = new Map(window.beatKit.map(voice =>
    [voice.note, { ...voice, defaultBuffer: null, fallback: null, replacement: null, loading: null, revision: 0 }]
  ));
  const pending = [];
  let context = null;
  let output;
  const mixRange = 4;
  let enabling = 0;
  let enabled = false;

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
      context.addEventListener('statechange', flush);
    }
    return context;
  }

  function loadDefault(voice) {
    if (voice.defaultBuffer) return Promise.resolve();
    if (!voice.loading) {
      voice.loading = (async () => {
        // Keep the shipped sound available even if a replacement wins during kit loading.
        voice.defaultBuffer = await decodeFile(voice.file);
        if (voice.fallback) {
          voice.fallback = null;
          if (!voice.replacement) notifySample(voice.note);
        }
      })().catch(error => {
        if (!voice.replacement && !voice.fallback) throw error;
      }).finally(() => {
        voice.loading = null;
      });
    }
    return voice.loading;
  }

  async function decodeFile(file) {
    const response = await fetch(new URL(file, sampleRoot));
    if (!response.ok) throw new Error('Could not load ' + file + ' (HTTP ' + response.status + ')');
    return audioContext().decodeAudioData(await response.arrayBuffer());
  }

  function play(voice, velocity, time, tone) {
    const source = context.createBufferSource();
    const gain = context.createGain();
    const start = Math.max(context.currentTime, time);
    const level = velocity / (127 * mixRange);
    const colour = Number.isFinite(tone) ? 2 * Math.min(1, Math.max(0, tone)) - 1 : 0;
    const softLayer = velocity < 64 ? voice.softBuffer : null;
    source.buffer = voice.replacement?.buffer ?? softLayer ?? voice.defaultBuffer ?? voice.fallback;
    gain.gain.value = level;
    let shelf;
    if (colour !== 0) {
      // Change attack and overtones on this hit, including on an imported sample.
      shelf = context.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = Math.min(voice.shelfHz, context.sampleRate * 0.45);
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
    source.start(start);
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

  function prepareKit() {
    const ready = Promise.all(Array.from(voices.values(), loadDefault));
    for (const voice of voices.values()) {
      if (voice.softFile && !voice.softLoading) {
        // Start optional layers once, independently of the first playable hit.
        voice.softLoading = decodeFile(voice.softFile)
          .then(buffer => { voice.softBuffer = buffer; })
          .catch(() => {});
      }
    }
    return ready;
  }

  // Call from a user gesture. The resolved context exposes the audio clock.
  async function enableAudio() {
    const ctx = audioContext();
    enabling++;
    try {
      const resumed = ctx.state === 'running' ? Promise.resolve() : ctx.resume();
      await Promise.all([resumed, prepareKit()]);
      enabled = true;
      if (ctx.state === 'running') flush();
      else pending.length = 0;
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

    if (enabled) {
      // A live hit played during an interruption must not sound later at resume.
      if (context.state !== 'running') return false;
      play(voice, velocity, when ?? context.currentTime);
    } else {
      // Bound the backlog if a device streams MIDI before the browser unlocks audio.
      if (pending.length >= 256) return false;
      pending.push({ voice, velocity, when, arrival: performance.now() });
    }
    return true;
  }

  function notifySample(note, undo) {
    window.dispatchEvent(new CustomEvent('beat-entry:sample-replaced', { detail: { note, undo } }));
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
      buffer = await audioContext().decodeAudioData(sample.slice(0));
    } else if (sample instanceof Blob) {
      buffer = await audioContext().decodeAudioData(await sample.arrayBuffer());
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
      if (!previous && !voice.defaultBuffer && enabled) {
        // If the kit loaded using this replacement during an outage, keep a
        // playable buffer until the retry has restored the shipped sample.
        voice.fallback = buffer;
        void loadDefault(voice);
      } else {
        notifySample(note);
      }
      return true;
    }
    notifySample(note, undo);
    return true;
  }

  // A transport owns these scheduled voices and can cancel them on stop or live edits.
  function schedule(note, velocity, time, tone) {
    const voice = voices.get(note);
    if (!enabled || context.state !== 'running' || !voice || !Number.isInteger(velocity)
        || velocity < 1 || velocity > 127 || !Number.isFinite(time)) return null;
    return play(voice, velocity, time, tone);
  }

  window.beatDrums = { prepareKit, enableAudio, send, setSample, schedule };
})();
