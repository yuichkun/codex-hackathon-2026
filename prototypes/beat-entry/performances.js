(() => {
  'use strict';

  // Three playable voices. Keep GM kit articulations and Roland TD-11 edge/rim keys
  // used by the Groove MIDI Dataset (https://magenta.withgoogle.com/datasets/groove).
  const voices = new Map();
  for (const [voice, keys] of [
    [36, [35, 36]],                                           // Bass drums
    [38, [37, 38, 39, 40, 41, 43, 45, 47, 48, 50, 58]],       // Snares, clap, toms and TD-11 floor-tom rim
    [42, [22, 26, 42, 44, 46, 49, 51, 52, 53, 55, 57, 59]],   // Hats, rides and crashes
  ]) for (const key of keys) voices.set(key, voice);

  const stepAt = position => Math.min(15, Math.round(position));

  function requireKind(kind) {
    if (kind !== 'beat' && kind !== 'fill') throw new Error('Choose beat or fill for this MIDI performance.');
  }

  function readTrack(bytes, channels) {
    let cursor = 0, tick = 0, running = 0;
    function byte() {
      if (cursor >= bytes.length) throw new Error('Truncated MIDI track.');
      return bytes[cursor++];
    }
    function dataByte() {
      const value = byte();
      if (value >= 128) throw new Error('Invalid MIDI data byte.');
      return value;
    }
    function variable() {
      let value = 0;
      for (let count = 0; count < 4; count++) {
        const part = byte();
        value = value * 128 + (part & 127);
        if (part < 128) return value;
      }
      throw new Error('Invalid MIDI variable-length quantity.');
    }

    while (cursor < bytes.length) {
      tick += variable();
      if (!Number.isSafeInteger(tick)) throw new Error('MIDI tick position exceeds exact integer precision.');
      const status = bytes[cursor] >= 128 ? byte() : running;
      if (status >= 0x80 && status < 0xf0) {
        running = status;
        const type = status >> 4;
        const key = dataByte();
        if (type === 0xc || type === 0xd) continue;
        const value = dataByte();
        if (type === 9 && value) {
          const channel = channels[status & 15];
          channel.used = true;
          const note = voices.get(key);
          if (note) channel.hits.push({ tick, note, velocity: value });
          else if (key < 35 || key > 81) channel.melodicKeys = true;
        }
        continue;
      }
      if (status !== 0xff && status !== 0xf0 && status !== 0xf7) throw new Error('Invalid MIDI status or running status.');
      running = 0;
      const meta = status === 0xff ? dataByte() : -1;
      const size = variable();
      if (cursor + size > bytes.length) throw new Error('Truncated MIDI event.');
      if (meta === 0x58 && (size !== 4 || bytes[cursor] !== 4 || bytes[cursor + 1] !== 2 || bytes[cursor + 3] !== 8)) {
        throw new Error('Only regular 4/4 MIDI performances are supported.');
      }
      if (meta === 0x2f) {
        if (size || cursor !== bytes.length) throw new Error('Unexpected data after MIDI end-of-track.');
        return;
      }
      cursor += size;
    }
    throw new Error('Missing MIDI end-of-track.');
  }

  // Pure parser: no playback, network or library mutations. The caller classifies the
  // performance; a file's title, tempo or note density does not determine beat vs fill.
  function parseMidi(input, { name, kind } = {}) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Name the MIDI source.');
    requireKind(kind);
    let bytes;
    if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else if (Object.prototype.toString.call(input) === '[object ArrayBuffer]') bytes = new Uint8Array(input);
    else throw new Error('Expected Standard MIDI File bytes.');

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = p => String.fromCharCode(...bytes.subarray(p, p + 4));
    if (bytes.length < 14 || tag(0) !== 'MThd') throw new Error('Missing Standard MIDI File header.');
    const headerLength = view.getUint32(4);
    if (headerLength < 6 || headerLength > bytes.length - 8) throw new Error('Invalid MIDI header length.');
    const format = view.getUint16(8), count = view.getUint16(10), ppq = view.getUint16(12);
    if (format > 1) throw new Error('Only Standard MIDI File formats 0 and 1 are supported.');
    if (!count || (format === 0 && count !== 1)) throw new Error('Invalid MIDI track count.');
    if (!ppq || ppq >= 0x8000) throw new Error('MIDI must use ticks per quarter note (PPQ) rather than SMPTE time.');
    const channels = Array.from({ length: 16 }, () => ({ used: false, hits: [], melodicKeys: false }));
    let tracks = 0, cursor = 8 + headerLength;
    while (cursor < bytes.length) {
      if (cursor + 8 > bytes.length) throw new Error('Truncated MIDI chunk header.');
      const id = tag(cursor), size = view.getUint32(cursor + 4);
      cursor += 8;
      if (cursor + size > bytes.length) throw new Error('Truncated MIDI chunk.');
      if (id === 'MTrk') {
        readTrack(bytes.subarray(cursor, cursor + size), channels);
        tracks++;
      }
      cursor += size;
    }
    if (tracks !== count) throw new Error('MIDI track count does not match its header.');

    // Prefer GM channel 10 even if pitched tracks also contain mapped keys.
    // Explicit drum imports may use another single channel with drum-range keys.
    const used = channels.filter(channel => channel.used);
    const drums = channels[9].used ? channels[9] : used.length === 1 && !used[0].melodicKeys ? used[0] : null;
    if (!drums?.hits.length) throw new Error('No supported drum notes on channel 10 or a single drum channel.');
    const bars = new Map();
    const barTicks = ppq * 4;
    for (const { tick, note, velocity } of drums.hits.sort((a, b) => a.tick - b.tick || a.note - b.note)) {
      const bar = Math.floor(tick / barTicks);
      const position = (tick % barTicks) * 4 / ppq;
      const step = stepAt(position);
      if (!bars.has(bar)) bars.set(bar, []);
      bars.get(bar).push(Object.freeze({ step, note, offset: position - step, velocity }));
    }
    // Leave empty measures out of the search pool; bar always retains the source index.
    return Object.freeze(Array.from(bars, ([bar, events]) => Object.freeze({
      id: 'midi:' + encodeURIComponent(name) + '#' + bar, bar, kind, events: Object.freeze(events),
    })));
  }

  let prepared = [];
  let imports = new Map();
  let library = null;

  function getPatterns() {
    if (library) return library;
    const byId = new Map(prepared.map(pattern => [pattern.id, pattern]));
    const sources = new Set();
    for (const { signature, patterns } of imports.values()) {
      if (sources.has(signature)) continue;
      sources.add(signature);
      for (const pattern of patterns) byId.set(pattern.id, pattern);
    }
    library = Object.freeze([...byId.values()]);
    return library;
  }

  function importMidi(bytes, options) {
    const patterns = parseMidi(bytes, options);
    // An identical renamed file does not give that performance extra weight. Repeated
    // bars and overlapping same-voice hits within a source remain distinct.
    const signature = JSON.stringify(patterns.map(p => [p.kind, p.bar, p.events]));
    const previous = imports.get(options.name);
    if (previous?.signature === signature) return previous.patterns;
    imports.set(options.name, { patterns, signature });
    library = null;
    return patterns;
  }

  // Replace the optional preprocessed dataset while retaining explicit local imports.
  function loadPatterns(records) {
    if (!Array.isArray(records)) throw new Error('Expected a list of performance patterns.');
    const ids = new Set();
    const next = records.map(record => {
      if (!record || typeof record.id !== 'string' || !record.id.trim() || ids.has(record.id)) throw new Error('Invalid or duplicate pattern ID.');
      requireKind(record.kind);
      ids.add(record.id);
      if (!Array.isArray(record.events) || !record.events.length) throw new Error('Performance pattern contains no hits.');
      const events = record.events.map(({ step, note, velocity, offset }) => {
        const position = step + offset;
        if (!Number.isInteger(step) || step < 0 || step > 15 || ![36, 38, 42].includes(note)
          || !Number.isInteger(velocity) || velocity < 1 || velocity > 127 || !Number.isFinite(offset)
          || position < 0 || position >= 16 || step !== stepAt(position)) throw new Error('Invalid performance hit.');
        return Object.freeze({ step, note, offset, velocity });
      });
      const pattern = { id: record.id, kind: record.kind, events: Object.freeze(events.sort((a, b) => a.step + a.offset - (b.step + b.offset) || a.note - b.note)) };
      if (record.bar !== undefined) {
        if (!Number.isSafeInteger(record.bar) || record.bar < 0) throw new Error('Invalid source bar.');
        pattern.bar = record.bar;
      }
      return Object.freeze(pattern);
    });
    prepared = next;
    library = null;
    return getPatterns();
  }

  function checkpoint() {
    const previousPrepared = prepared;
    const previousImports = new Map(imports);
    const previousLibrary = library;
    return () => {
      prepared = previousPrepared;
      imports = new Map(previousImports);
      library = previousLibrary;
    };
  }

  window.beatPerformances = { getPatterns, parseMidi, importMidi, loadPatterns, checkpoint };
})();
