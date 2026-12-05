const test = require('node:test');
const assert = require('node:assert/strict');

const browserWindow = {};
globalThis.window = browserWindow;
require('../rhythm.js');
const rhythm = window.beatRhythm;
delete globalThis.window;

function stroke(color, y, steps) {
  return steps.map(step => ({ color, x: step / 16, y }));
}

const sketch = [
  ...stroke('blue', 0.85, [0, 8, 10]),
  ...stroke('yellow', 0.5, [4, 12]),
  ...stroke('red', 0.12, [0, 2, 4, 6, 8, 10, 12, 14])
];
const direction = { density: 0.5, tension: 0.5 };

function onsets(pattern) {
  return pattern.map(event => event.step + '/' + event.note);
}

test('role inference follows the sketch, including when colors are relabeled', () => {
  const mapping = rhythm.infer(sketch);
  assert.deepEqual(mapping, { blue: 36, yellow: 38, red: 42 });
  const rename = { blue: 'red', yellow: 'blue', red: 'yellow' };
  const recolored = sketch.map(mark => ({ ...mark, color: rename[mark.color] }));
  const swapped = rhythm.infer(recolored);
  for (const color of Object.keys(rename)) assert.equal(swapped[rename[color]], mapping[color]);
  assert.deepEqual(rhythm.generate(recolored, direction, swapped), rhythm.generate(sketch, direction, mapping));
});

function disco(subdivision = 0, response = [1, 2]) {
  const draw = (color, y, beats) => beats.map(beat => ({ color, x: 0.53 + beat * 0.095, y }));
  const fine = Array.from({ length: 4 * subdivision }, (_, i) => i / subdivision);
  return [...draw('red', 0.72, [0, 1, 2, 3]), ...draw('blue', 0.47, response), ...draw('yellow', 0.19, fine)];
}

test('four regular marks on the right imply four-on-the-floor; the drawing origin never fixes a note', () => {
  assert.deepEqual(rhythm.generate([], direction), []);
  const input = disco();
  assert.deepEqual(rhythm.infer(input), { red: 36, blue: 38 });
  const patterns = rhythm.generate(input, direction);
  assert.equal(new Set(patterns.map(p => onsets(p).join(','))).size, 3);
  for (const pattern of patterns) {
    const kicks = pattern.filter(e => e.note === 36);
    assert.deepEqual(kicks.map(e => e.step), [0, 4, 8, 12]);
    assert.ok(kicks.every(e => e.velocity >= 78));
    for (const step of [4, 12]) assert.ok(pattern.some(e => e.note === 38 && e.step === step));
    for (const { step, note, velocity } of pattern) {
      assert.ok(Number.isInteger(step) && step >= 0 && step < 16);
      assert.ok([36, 38, 42].includes(note));
      assert.ok(Number.isInteger(velocity) && velocity >= 1 && velocity <= 127);
    }
  }
  const single = color => [{ color, x: 0.91, y: 0.15 }];
  assert.deepEqual(rhythm.generate(single('red'), direction),
    rhythm.generate([{ color: 'yellow', x: 0.12, y: 0.88 }], direction));
});

test('spacing, overlays and subdivisions survive translation, independent axis scaling, jitter and sparse outliers', () => {
  const input = disco(4);
  const candidates = rhythm.generate(input, direction);
  const rename = { red: 'yellow', blue: 'red', yellow: 'blue' };
  const moved = input.map((m, i) => ({
    color: rename[m.color], x: .12 + .35 * (m.x + .002 * (i % 3 - 1)), y: .27 + .6 * m.y
  }));
  assert.deepEqual(rhythm.infer(moved), { yellow: 36, red: 38, blue: 42 });
  assert.deepEqual(rhythm.generate(moved, direction), candidates);
  assert.deepEqual(rhythm.generate([...input, { color: 'red', x: .08, y: .73 },
    { color: 'red', x: .99, y: .71 }], direction), candidates);
  assert.deepEqual(rhythm.generate(input.concat(input), direction), candidates);
  assert.notDeepEqual(rhythm.generate(disco(4, [0, 3]), direction), candidates);
  const eighths = rhythm.generate(disco(2), direction);
  candidates.forEach((pattern, i) => {
    assert.deepEqual(pattern.filter(e => e.note === 42).map(e => e.step), Array.from({ length: 16 }, (_, n) => n));
    assert.ok(eighths[i].filter(e => e.note === 42).length < 16);
  });
});

test('increasing density adds hits and increasing tension accents the downbeat', () => {
  const sparse = rhythm.generate(sketch, { density: 0, tension: 0 });
  const dense = rhythm.generate(sketch, { density: 1, tension: 0 });
  const intense = rhythm.generate(sketch, { density: 0, tension: 1 });
  const downbeat = pattern => pattern.find(event => event.note === 36 && event.step === 0);
  sparse.forEach((pattern, i) => {
    assert.ok(dense[i].length > pattern.length);
    assert.ok(downbeat(intense[i]).velocity > downbeat(pattern).velocity);
  });
});

test('extension preserves the original bar and shortening discards only later events', () => {
  const original = rhythm.generate(sketch, direction)[0];
  const saved = structuredClone(original);
  const longer = rhythm.extend(original, 1, 4, direction);
  assert.deepEqual(original, saved);
  assert.deepEqual(longer.filter(event => event.step < 16), saved);
  assert.deepEqual(new Set(longer.map(event => Math.floor(event.step / 16))), new Set([0, 1, 2, 3]));
  assert.deepEqual(rhythm.extend(longer, 4, 1, direction), saved);
  assert.deepEqual(rhythm.extend(saved, 1, 4, direction), longer);
});

test('seeded inpainting touches only selected instruments in the half-open step range', () => {
  const pattern = rhythm.generate(sketch, direction)[0];
  const source = pattern.concat(pattern.map(e => ({ ...e, step: 16 + e.step })));
  const saved = structuredClone(source);
  const mask = { start: 4, end: 16, notes: [36, 42] };
  const outside = e => e.step < mask.start || e.step >= mask.end || !mask.notes.includes(e.note);
  const result = rhythm.inpaint(source, mask, direction, 17);
  assert.deepEqual(source, saved);
  assert.deepEqual(result.filter(outside), saved.filter(outside));
  assert.notDeepEqual(result, saved);
  assert.deepEqual(rhythm.inpaint(source, mask, direction, 17), result);
  assert.notDeepEqual(rhythm.inpaint(source, mask, direction, 18), result);
});

test('recorded beat search uses grid geometry and retains the original dynamics, timing, and doubles', t => {
  const event = (step, note, offset, velocity) => ({ step, note, offset, velocity });
  const call = event(0, 36, -0.19, 83);
  const answer = [event(12, 38, -0.23, 43), event(12, 38, 0.17, 107)];
  const take = { id: 'matching-fixture', kind: 'beat', events: [call, ...answer] };
  const irrelevant = { id: 'other-fixture', kind: 'beat', events: [event(5, 36, 0.01, 125)] };
  const fill = { id: 'fill-fixture', kind: 'fill', events: [event(12, 38, 0.08, 90)] };
  let patterns = [irrelevant, fill, take];
  browserWindow.beatPerformances = { getPatterns: () => patterns };
  t.after(() => { delete browserWindow.beatPerformances; });
  const input = [...stroke('blue', .91, [0]), ...stroke('red', .48, [12])];
  for (const density of [0, 1]) {
    for (const tension of [0, 1]) {
      const candidates = rhythm.generate(input, { density, tension });
      assert.equal(new Set(candidates.map(pattern => JSON.stringify(pattern))).size, 3);
      for (const candidate of candidates) {
        assert.deepEqual(candidate.filter(e => e.step === 0 && e.note === 36), [call]);
        assert.deepEqual(candidate.filter(e => e.step === 12 && e.note === 38), answer);
        assert.ok(candidate.some(e => e.offset === undefined));
      }
    }
  }
  // Change only expressive timing and velocity. The same quantized cell must still win.
  const quieter = { ...call, velocity: 12, offset: 0.39 };
  patterns = [irrelevant, fill, { ...take, events: [quieter, ...answer] }];
  assert.deepEqual(rhythm.generate(input, direction)[0].find(e => e.step === 0 && e.note === 36), quieter);
});

test('a recorded fill changes only the chosen grid range and keeps original hits in an extension', t => {
  const flam = [
    { step: 14, note: 38, offset: -0.28, velocity: 36 },
    { step: 14, note: 38, offset: 0.14, velocity: 103 }
  ];
  const finalHat = { step: 15, note: 42, offset: 0.71, velocity: 72 };
  const fill = { id: 'ending-fixture', kind: 'fill', events: [...flam, finalHat] };
  browserWindow.beatPerformances = { getPatterns: () => [fill] };
  t.after(() => { delete browserWindow.beatPerformances; });
  const source = rhythm.generate(sketch, direction)[0].map(e => ({ ...e, offset: 0.08 }));
  const mask = { start: 13, end: 15, notes: [38] };
  const outside = e => e.step < 13 || e.step >= 15 || e.note !== 38;
  const edited = rhythm.inpaint(source, mask, direction, 9);
  assert.deepEqual(edited.filter(outside), source.filter(outside));
  assert.deepEqual(edited.filter(e => e.step === 14 && e.note === 38), flam);
  // The fill tail can be placed earlier. Integer placement moves; its signed microtiming does not.
  const tail = rhythm.inpaint(source, { start: 5, end: 6, notes: [42] }, direction, 9);
  assert.deepEqual(tail.filter(e => e.step === 5 && e.note === 42), [{ ...finalHat, step: 5 }]);
  const extended = rhythm.extend(source, 1, 2, { density: 1, tension: 1 });
  assert.deepEqual(extended.filter(e => e.step < 16), source);
  const performed = extended.filter(e => e.step >= 16 && e.offset !== undefined);
  assert.ok(performed.length > 0);
  for (const e of performed) assert.ok(fill.events.some(hit =>
    hit.step + 16 === e.step && hit.note === e.note && hit.offset === e.offset && hit.velocity === e.velocity));
});

test('moving a secondary phrase relative to a pulse changes the best performed take', t => {
  const track = (id, steps, downbeatOffset) => ({
    id, kind: 'beat', events: [
      ...[0, 4, 8, 12].map(step => ({ step, note: 36, velocity: 104, offset: downbeatOffset })),
      ...steps.map(step => ({ step, note: 38, velocity: 81, offset: 0.07 }))
    ]
  });
  const early = track('early-response-fixture', [2, 10], -0.12);
  const late = track('late-response-fixture', [6, 14], 0.21);
  browserWindow.beatPerformances = { getPatterns: () => [late, early] };
  t.after(() => { delete browserWindow.beatPerformances; });
  for (const [response, donor] of [[[.5, 2.5], early], [[1.5, 3.5], late]]) {
    const input = disco(0, response);
    const candidates = rhythm.generate(input, direction);
    assert.deepEqual(rhythm.infer(input), { red: 36, blue: 38 });
    assert.deepEqual(candidates[0].filter(e => e.note === 36), donor.events.filter(e => e.note === 36));
    assert.deepEqual(rhythm.generate(input.map(m => ({ ...m, x: m.x * .7 - .2, y: m.y * .5 + .1 })), direction), candidates);
  }
});

test('editing the last beat of bar four preserves the early pickup and rejects new strikes outside audible bounds', t => {
  const source = [
    { step: 59, note: 38, offset: .25, velocity: 52 },
    { step: 60, note: 38, offset: -.22, velocity: 81 },
    { step: 61, note: 42, offset: .07, velocity: 77 },
    { step: 62, note: 38, offset: .12, velocity: 95 },
    { step: 64, note: 36, offset: -.12, velocity: 101 }
  ];
  const bad = { step: 12, note: 38, offset: -.29, velocity: 39 };
  const good = { step: 12, note: 38, offset: .14, velocity: 114 };
  browserWindow.beatPerformances = { getPatterns: () => [{ id: 'pickup-fixture', kind: 'fill', events: [bad, good] }] };
  t.after(() => { delete browserWindow.beatPerformances; });
  const inside = e => e.note === 38 && e.step >= 60 && e.step < 64
    && e.step + e.offset >= 60 && e.step + e.offset < 64;
  const result = rhythm.inpaint(source, { start: 60, end: 64, notes: [38] }, direction, 51);
  const protectedEvents = source.filter(e => !inside(e));
  for (const original of protectedEvents) assert.ok(result.some(e => JSON.stringify(e) === JSON.stringify(original)));
  const performed = result.filter(e => !source.some(old => JSON.stringify(old) === JSON.stringify(e)) && e.offset !== undefined);
  assert.deepEqual(performed, [{ ...good, step: 60 }]);
  assert.ok(performed.every(inside));
});
