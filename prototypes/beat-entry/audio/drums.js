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
  let importedKit = null;
  let kitRevision = 0;
  let preparingStock = null;
  let finishStockWait;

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
          if (!voice.replacement && !importedKit) notifySample(voice.note);
        }
      })().catch(error => {
        if (!voice.replacement && !voice.fallback && !importedKit) throw error;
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
    const imported = voice.replacement ? null : importedKit?.get(voice.note);
    const level = velocity / (127 * mixRange) * (imported?.volume ?? 1);
    const colour = Number.isFinite(tone) ? 2 * Math.min(1, Math.max(0, tone)) - 1 : 0;
    const softLayer = velocity < 64 ? voice.softBuffer : null;
    source.buffer = voice.replacement?.buffer ?? imported?.buffer ?? softLayer ?? voice.defaultBuffer ?? voice.fallback;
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
    if (imported) source.start(start, imported.offset, imported.duration);
    else source.start(start);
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

  async function prepareKit() {
    if (window.beatLocalKitReady) await window.beatLocalKitReady.catch(() => {});
    if (importedKit) return;
    if (preparingStock) return preparingStock;
    // A local import can finish while a slow or offline stock fetch is pending.
    preparingStock = new Promise((resolve, reject) => {
      finishStockWait = resolve;
      Promise.all(Array.from(voices.values(), loadDefault)).then(resolve, reject);
    }).finally(() => {
      preparingStock = null;
      finishStockWait = null;
    });
    for (const voice of voices.values()) {
      if (voice.softFile && !voice.softLoading) {
        // Start optional layers once, independently of the first playable hit.
        voice.softLoading = decodeFile(voice.softFile)
          .then(buffer => { voice.softBuffer = buffer; })
          .catch(() => {});
      }
    }
    return preparingStock;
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

  async function setKit(entries) {
    const revision = ++kitRevision;
    if (!Array.isArray(entries) || entries.length !== voices.size) throw new TypeError('Expected one sample per drum lane');
    const names = new Map();
    for (const entry of entries) {
      if (!entry || !voices.has(entry.note) || names.has(entry.note)) throw new RangeError('Invalid or duplicate drum lane');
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
        return [note, { buffer, offset: start * buffer.duration, duration: (end - start) * buffer.duration, volume }];
      }));
    } catch (error) {
      if (revision !== kitRevision) return false;
      throw error;
    }
    if (revision !== kitRevision) return false;
    importedKit = new Map(decoded);
    for (const voice of voices.values()) {
      voice.revision++;
      voice.replacement = null;
      voice.fallback = null;
    }
    finishStockWait?.();
    window.dispatchEvent(new CustomEvent('beat-entry:kit-loaded', { detail: { names } }));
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
      if (!previous && !importedKit && !voice.defaultBuffer && enabled) {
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

  window.beatDrums = { prepareKit, enableAudio, send, setKit, setSample, schedule };
})();
