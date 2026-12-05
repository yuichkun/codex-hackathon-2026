(() => {
  'use strict';

  // Keep independent kit voices and map neighboring GM and TD-11 articulations
  // to the closest playable drum. Channel 10 files retain their original timing.
  const voices = new Map();
  for (const [voice, keys] of [
    [36, [35, 36]], [38, [37, 38, 40]], [39, [39]],
    [45, [41, 43, 45, 58]], [50, [47, 48, 50]],
    [42, [22, 42, 44]], [46, [26, 46]], [51, [49, 51, 52, 53, 55, 57, 59]]
  ]) for (const key of keys) voices.set(key, voice);

  const stepAt = position => Math.min(15, Math.round(position));

  function requireKind(kind) {
    if (kind !== 'beat' && kind !== 'fill') throw new Error('Choose beat or fill for this MIDI performance.');
  }

  function readTrack(bytes, channels, tempos) {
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
          if (note || tempos) channel.hits.push({ tick, sourceNote: key, note: note ?? key, velocity: value });
          if (!note && (key < 35 || key > 81)) channel.melodicKeys = true;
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
      if (meta === 0x51 && tempos) {
        if (size !== 3) throw new Error('Invalid MIDI tempo event.');
        const micros = bytes[cursor] * 65536 + bytes[cursor + 1] * 256 + bytes[cursor + 2];
        if (!micros) throw new Error('MIDI tempo must be positive.');
        tempos.push({ tick, micros });
      }
      if (meta === 0x2f) {
        if (size || cursor !== bytes.length) throw new Error('Unexpected data after MIDI end-of-track.');
        return;
      }
      cursor += size;
    }
    throw new Error('Missing MIDI end-of-track.');
  }

  // MIDI tempo applies from its tick onward. Fold conductor and drum tracks together,
  // retaining the standard 500,000 microseconds per quarter until a change occurs.
  function makeClock(tempos, ppq) {
    const segments = [{ tick: 0, seconds: 0, micros: 500000 }];
    for (const tempo of tempos.sort((a, b) => a.tick - b.tick)) {
      const previous = segments[segments.length - 1];
      if (tempo.tick === previous.tick) {
        previous.micros = tempo.micros;
      } else {
        const seconds = previous.seconds + (tempo.tick - previous.tick) / ppq * previous.micros / 1e6;
        segments.push({ ...tempo, seconds });
      }
    }
    return tick => {
      let left = 0, right = segments.length;
      while (left + 1 < right) {
        const middle = Math.floor((left + right) / 2);
        if (segments[middle].tick <= tick) left = middle;
        else right = middle;
      }
      const segment = segments[left];
      return segment.seconds + (tick - segment.tick) / ppq * segment.micros / 1e6;
    };
  }

  // Pure parser: no playback, network or library mutations. The caller classifies the
  // performance; a file's title, tempo or note density does not determine beat vs fill.
  function readBars(input, { name, kind } = {}, preserveSource) {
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
    const tempos = preserveSource ? [] : null;
    let tracks = 0, cursor = 8 + headerLength;
    while (cursor < bytes.length) {
      if (cursor + 8 > bytes.length) throw new Error('Truncated MIDI chunk header.');
      const id = tag(cursor), size = view.getUint32(cursor + 4);
      cursor += 8;
      if (cursor + size > bytes.length) throw new Error('Truncated MIDI chunk.');
      if (id === 'MTrk') {
        readTrack(bytes.subarray(cursor, cursor + size), channels, tempos);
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
    const secondsAt = preserveSource ? makeClock(tempos, ppq) : null;
    // Keep same-tick source events in file order; the searchable library orders ties by kit note.
    drums.hits.sort((a, b) => a.tick - b.tick || (preserveSource ? 0 : a.note - b.note));
    for (const { tick, note, sourceNote, velocity } of drums.hits) {
      const bar = Math.floor(tick / barTicks);
      const position = (tick % barTicks) * 4 / ppq;
      const step = stepAt(position);
      if (!bars.has(bar)) {
        const pattern = { id: 'midi:' + encodeURIComponent(name) + '#' + bar, bar, kind, events: [] };
        if (secondsAt) {
          pattern.source = name;
          pattern.durationSeconds = secondsAt((bar + 1) * barTicks) - secondsAt(bar * barTicks);
        }
        bars.set(bar, pattern);
      }
      const event = { step, note, offset: position - step, velocity };
      if (secondsAt) {
        event.sourceNote = sourceNote;
        event.seconds = secondsAt(tick) - secondsAt(bar * barTicks);
      }
      bars.get(bar).events.push(Object.freeze(event));
    }
    // Leave empty measures out of the search pool; bar always retains the source index.
    for (const pattern of bars.values()) {
      Object.freeze(pattern.events);
      Object.freeze(pattern);
    }
    return Object.freeze([...bars.values()]);
  }

  const parseMidi = (input, options) => readBars(input, options, false);
  const parseSourceBars = (input, options) => readBars(input, options, true);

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
        if (!Number.isInteger(step) || step < 0 || step > 15 || voices.get(note) !== note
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

  window.beatPerformances = { getPatterns, parseMidi, parseSourceBars, importMidi, loadPatterns, checkpoint };
})();
