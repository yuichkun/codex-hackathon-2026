(() => {
  'use strict';

  const schema = 'beat-entry.calibration';
  const schemaVersion = 1;
  const prefix = schema + '.v1.trial.';
  const ppq = 96;
  const stepTicks = ppq / 4;
  const steps = 16;
  const onset = e => e.step + (e.offset ?? 0);
  const generatorGitBlob = 'dd8593ff3f093150908103d59efb9efbb18f4701';
  let sequence = 0;

  // Write a one-track Standard MIDI File. The reference notes and MIDI bytes
  // share the same tick positions, including deliberately pushed or delayed hits.
  function midiBytes(events) {
    const track = [0, 0xff, 0x51, 3, 7, 0xa1, 0x20, 0, 0xff, 0x58, 4, 4, 2, 24, 8];
    const messages = events.flatMap(({ step, note, velocity, offset = 0 }) => {
      const tick = Math.round((step + offset) * stepTicks);
      return [[tick, 0x99, note, velocity], [tick + 6, 0x89, note, 0]];
    }).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    let previous = 0;
    function at(tick, ...message) {
      let delta = tick - previous;
      const bytes = [delta & 127];
      while (delta >= 128) {
        delta = Math.floor(delta / 128);
        bytes.unshift(128 | (delta & 127));
      }
      track.push(...bytes, ...message);
      previous = tick;
    }
    for (const [tick, status, note, velocity] of messages) at(tick, status, note, velocity);
    at(steps * stepTicks, 0xff, 0x2f, 0);
    const n = track.length;
    return [77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, ppq,
      77, 84, 114, 107, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...track];
  }

  // Original programmed reference scores. Each row is [step, velocity, optional tick offset].
  function reference(id, name, kick, snare, hat) {
    const events = [kick, snare, hat].flatMap((part, voice) => part.map(([step, velocity, ticks = 0]) =>
      Object.freeze({ step, note: [36, 38, 42][voice], velocity, ...(ticks ? { offset: ticks / stepTicks } : {}) })
    )).sort((a, b) => onset(a) - onset(b) || a.note - b.note);
    return Object.freeze({
      id, name, author: 'Beat Entry — original programmed reference', bpm: 120,
      steps, ppq, timeSignature: Object.freeze([4, 4]),
      events: Object.freeze(events), midiBytes: Object.freeze(midiBytes(events))
    });
  }

  const references = Object.freeze([
    reference('floor-v1', 'Four on the Floor',
      [[0,112],[4,104],[8,110],[12,104]], [[4,97],[12,103]],
      [[2,78],[6,71],[10,81],[14,76]]),
    reference('break-v1', 'Syncopation',
      [[0,110],[3,79],[6,97],[10,87],[14,100]],
      [[4,107,1],[7,38,-2],[12,114,1],[15,54]],
      [[0,78],[2,61,2],[4,71],[6,58,2],[8,79],[10,64,2],[12,72],[14,59,2]]),
    reference('halftime-v1', 'Half Time',
      [[0,113],[7,78],[13,90]], [[8,116,2]],
      [[0,82],[2,58,9],[4,74],[6,51,9],[8,81],[10,58,9],[12,72],[14,53,9]]),
    reference('dialogue-v1', 'Call and Response',
      [[0,108],[2,84],[5,96]], [[8,109],[10,79],[13,103],[15,59,2]],
      [[0,66],[4,60],[8,67],[12,61]])
  ]);

  const units = Object.freeze({
    x: 'Fraction of sketch width from the left, 0..1',
    y: 'Fraction of sketch height from the top, 0..1',
    order: 'Zero-based placement order, independent of x/y',
    step: 'Zero-based sixteenth note in a 16-step measure',
    offset: 'Signed timing in sixteenth notes added to step, zero when omitted',
    note: 'MIDI note number; kick 36, snare 38, closed hi-hat 42',
    velocity: 'MIDI Note On velocity, 1..127',
    direction: 'density increases to the right, tension upwards; each 0..1',
    candidates: 'Three event arrays in preview display order',
    timestamp: 'UTC ISO 8601'
  });

  const isFraction = value => Number.isFinite(value) && value >= 0 && value <= 1;
  function saveTrial({ reference: selected, marks, direction, mapping, candidates }) {
    const groundTruth = references.find(item => item.id === selected?.id);
    if (!groundTruth || !isFraction(direction?.density) || !isFraction(direction?.tension)
      || !Array.isArray(marks) || !marks.length || !Array.isArray(candidates) || candidates.length !== 3) {
      throw new TypeError('Incomplete calibration trial');
    }
    const orderedMarks = marks.map(({ color, x, y }, order) => {
      if (typeof color !== 'string' || !isFraction(x) || !isFraction(y) || !Number.isInteger(mapping?.[color])) {
        throw new TypeError('Invalid calibration mark or role');
      }
      return { color, x, y, order };
    });
    for (const events of candidates) {
      if (!Array.isArray(events) || !events.length || events.some(e => !e || !Number.isInteger(e.step)
        || e.step < 0 || e.step >= steps || !Number.isInteger(e.note) || e.note < 0 || e.note > 127
        || !Number.isInteger(e.velocity) || e.velocity < 1 || e.velocity > 127
        || (e.offset !== undefined && !Number.isFinite(e.offset)))) throw new TypeError('Invalid calibration candidate');
    }

    const timestamp = new Date().toISOString();
    // Separate independent commits across tabs, even when submitted in the same millisecond.
    // A local counter also orders consecutive submissions sharing this timestamp.
    const entropy = window.crypto.getRandomValues(new Uint8Array(16));
    const randomId = Array.from(entropy, b => b.toString(16).padStart(2, '0')).join('');
    const id = timestamp + '-' + String(sequence++).padStart(8, '0') + '-' + randomId;
    const settings = {
      generator: 'beatRhythm.generate', generatorGitBlob, bpm: 120, stepsPerBar: steps, timeSignature: [4, 4],
      performancePatternIds: (window.beatPerformances?.getPatterns() || []).map(pattern => pattern.id)
    };
    const record = { schemaVersion, id, timestamp, reference: groundTruth, marks: orderedMarks,
      direction, mapping, candidates, settings };
    const json = JSON.stringify(record);
    const key = prefix + id;
    const storage = window.localStorage;
    if (storage.getItem(key) !== null) throw new Error('Calibration trial ID already exists');
    storage.setItem(key, json);
    return JSON.parse(json);
  }

  function listTrials() {
    const trials = [];
    const storage = window.localStorage;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const json = storage.getItem(key);
      if (json !== null) trials.push(JSON.parse(json));
    }
    return trials.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id));
  }

  function exportLog() {
    return { schema, schemaVersion, units, trials: listTrials() };
  }

  window.beatCalibrationData = Object.freeze({ references, saveTrial, listTrials, exportLog });
})();
