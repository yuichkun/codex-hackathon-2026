const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.window = {};
require('../performances.js');
const { parseMidi, importMidi, getPatterns, loadPatterns, checkpoint } = window.beatPerformances;
delete globalThis.window;

function chunk(name, data) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([Buffer.from(name), size, Buffer.from(data)]);
}
const end = [0, 0xff, 0x2f, 0];
function file(tracks, { format = tracks.length > 1 ? 1 : 0, ppq = 120 } = {}) {
  const header = Buffer.alloc(6);
  header.writeUInt16BE(format);
  header.writeUInt16BE(tracks.length, 2);
  header.writeUInt16BE(ppq, 4);
  return Buffer.concat([chunk('MThd', header), ...tracks.map(data => chunk('MTrk', data))]);
}
const source = { name: 'session/live.mid', kind: 'fill' };
const kit = file([[
  0, 0x99, 36, 118,
  28, 38, 52,           // Ahead of the next sixteenth at tick 30
  2, 40, 91,            // Flam on the same snare cell
  0, 38, 0,             // Note-off under running status
  0x83, 0x41, 22, 7,    // Tick 479, just inside this 480-tick bar
  1, 26, 127,           // Exactly at the start of bar 1
  0, 58, 48,            // TD-11 floor-tom rim
  0x87, 0x40, 35, 83,   // Bar 3, following one silent bar
  ...end,
]]);

test('preserves source bars, PPQ timing, velocity and same-cell flams', () => {
  const initial = getPatterns();
  const bars = parseMidi(kit, source);
  assert.equal(getPatterns(), initial);
  assert.deepEqual(bars.map(p => p.bar), [0, 1, 3]);
  assert.ok(bars.every(p => p.kind === 'fill'));
  assert.equal(new Set(bars.map(p => p.id)).size, 3);
  assert.deepEqual(bars[0].events.map(e => [e.note, e.velocity, e.step]), [
    [36, 118, 0], [38, 52, 1], [38, 91, 1], [42, 7, 15],
  ]);
  assert.deepEqual(bars[1].events, [
    { step: 0, note: 45, offset: 0, velocity: 48 }, { step: 0, note: 46, offset: 0, velocity: 127 },
  ]);
  assert.deepEqual(bars.flatMap(p => p.events.map(e => Math.round((16 * p.bar + e.step + e.offset) * 30))),
    [0, 28, 30, 479, 480, 480, 1440]);
});

test('type 1 filters pitched channels and skips tempo, controllers, SysEx and unknown chunks', () => {
  const tracks = [
    [0, 0xff, 0x58, 4, 4, 2, 24, 8, 0, 0xff, 0x51, 3, 7, 0xa1, 0x20, ...end],
    [0, 0xc0, 4, 0, 0x90, 36, 111, 0, 0x93, 38, 115, ...end],
    [0, 0xf0, 3, 1, 2, 0xf7, 0, 0x99, 46, 108, 60, 42, 33, 0, 0x89, 42, 20, ...end],
    [0x81, 0, 0x99, 49, 56, 0, 0xf7, 1, 5, 0, 0xb9, 4, 127, ...end],
  ];
  const bytes = Buffer.concat([file(tracks, { ppq: 240 }), chunk('XTRA', [142, 2])]);
  const [{ events }] = parseMidi(new DataView(bytes.buffer, bytes.byteOffset, bytes.length), source);
  assert.deepEqual(events.map(e => [e.note, e.velocity, e.step]), [[46, 108, 0], [42, 33, 1], [51, 56, 2]]);
  assert.ok(Math.abs(events[2].offset - 8 / 60) < 1e-12);
});

test('single-channel drum imports accepted and ambiguous multichannel files rejected', () => {
  assert.equal(parseMidi(file([[0, 0x92, 41, 119, 0, 0x92, 70, 30, ...end]]), source)[0].events[0].note, 45);
  assert.throws(() => parseMidi(file([[0, 0x90, 36, 40, 0, 0x91, 42, 30, ...end]]), source), /channel/);
  assert.throws(() => parseMidi(file([[0, 0x90, 36, 40, 0, 0x90, 94, 30, ...end]]), source), /channel/);
});

test('unsupported timing, format and malformed tracks rejected with diagnostics', () => {
  const failures = [
    [kit.subarray(0, kit.length - 2), /chunk/],
    [file([[0, 0xff, 0x58, 4, 3, 2, 24, 8, ...end]]), /4\/4/],
    [file([[...end]], { format: 2 }), /formats/],
    [file([[...end]], { ppq: 0xe728 }), /PPQ/],
    [file([[0, 0x99, 36, 90]]), /end-of-track/],
    [file([[0, 0x99, 36, 90, 0, 0xff, 5, 0, 0, 36, 109, ...end]]), /status/],
    [file([[0x80, 0x80, 0x80, 0x80, 0, ...end]]), /variable-length/],
    [file([[0, 0x99, 36, 140, ...end]]), /data byte/],
    [file([[0, 0xff, 0x03, 12, 1, 2, 3, ...end]]), /event/],
    [file([[...end]]), /drum/],
  ];
  for (const [bytes, message] of failures) assert.throws(() => parseMidi(bytes, source), message);
  assert.throws(() => parseMidi(kit, { name: 'unknown.mid' }), /beat or fill/);
});

test('atomic re-import and reclassification; renamed duplicate adds no weight', () => {
  const clean = checkpoint();
  importMidi(kit, source);
  const old = getPatterns();
  assert.equal(old.length, 3);
  importMidi(kit, source);
  assert.equal(getPatterns(), old);
  importMidi(kit, { ...source, name: 'renamed.mid' });
  assert.deepEqual(getPatterns(), old);
  const beforeFailure = getPatterns();
  assert.throws(() => importMidi(kit.subarray(0, -2), source));
  assert.equal(getPatterns(), beforeFailure);
  const undo = checkpoint();
  const replacement = file([[0, 0x99, 38, 101, ...end]]);
  for (const name of [source.name, 'renamed.mid']) importMidi(replacement, { name, kind: 'beat' });
  assert.equal(getPatterns().length, 1);
  assert.deepEqual(getPatterns()[0].events, [{ step: 0, note: 38, offset: 0, velocity: 101 }]);
  assert.equal(getPatterns()[0].kind, 'beat');
  undo();
  assert.equal(getPatterns(), beforeFailure);
  clean();
});

test('preprocessed library validates and restores atomically, independently of imports', () => {
  const clean = checkpoint();
  importMidi(kit, source);
  const local = getPatterns();
  const example = { id: 'dataset:example', kind: 'fill', bar: 12, events: [
    { step: 4, note: 38, velocity: 111, offset: -0.13 }, { step: 0, note: 36, velocity: 90, offset: 0.18 },
  ] };
  const pool = loadPatterns([example]);
  assert.deepEqual(pool.slice(1), local);
  assert.deepEqual(pool[0].events.map(e => e.note), [36, 38]);
  example.events[0].velocity = 10;
  assert.equal(pool[0].events[1].velocity, 111);
  assert.throws(() => loadPatterns([{ ...example, events: [{ step: 15, note: 42, offset: 1, velocity: 80 }] }]), /hit/);
  assert.throws(() => loadPatterns([example, example]), /duplicate/);
  assert.equal(getPatterns(), pool);
  const restore = checkpoint();
  assert.deepEqual(loadPatterns([]), local);
  restore();
  assert.equal(getPatterns(), pool);
  clean();
});

test('preprocessed hits use their nearest display step, including ties and the last step', () => {
  const restore = checkpoint();
  const pattern = (step, offset) => [{ id: 'boundary', kind: 'beat', events: [{ step, offset, note: 36, velocity: 85 }] }];
  for (const [step, offset] of [[0, 12], [0, 0.5], [4, -0.51]]) {
    assert.throws(() => loadPatterns(pattern(step, offset)), /hit/);
  }
  for (const [step, offset] of [[0, 0.49999], [1, -0.5], [15, 0.99999]]) {
    assert.deepEqual(loadPatterns(pattern(step, offset))[0].events, pattern(step, offset)[0].events);
  }
  const parsed = parseMidi(kit, source);
  assert.deepEqual(loadPatterns(parsed), parsed);
  restore();
});

test('all eight kit notes stay distinct after MIDI import and library validation', () => {
  const notes = [36, 38, 39, 42, 45, 46, 50, 51];
  const bytes = file([[...notes.flatMap(note => [0, 0x99, note, 95]), ...end]]);
  const patterns = parseMidi(bytes, source);
  assert.deepEqual(patterns[0].events.map(hit => hit.note), notes);
  const restore = checkpoint();
  try {
    assert.deepEqual(loadPatterns(patterns)[0].events, patterns[0].events);
  } finally {
    restore();
  }
});
