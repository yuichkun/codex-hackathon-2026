const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.window = {};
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

test('three playable candidates retain every sketched onset and coalesce marks in one cell', () => {
  assert.deepEqual(rhythm.generate([], direction), []);
  const mapping = rhythm.infer(sketch);
  const candidates = rhythm.generate(sketch, direction, mapping);
  assert.equal(candidates.length, 3);
  assert.equal(new Set(candidates.map(pattern => onsets(pattern).join(','))).size, 3);
  assert.deepEqual(rhythm.generate([...sketch, ...sketch], direction), candidates);
  for (const pattern of candidates) {
    const cells = new Set(onsets(pattern));
    assert.equal(cells.size, pattern.length);
    for (const mark of sketch) assert.ok(cells.has(Math.round(mark.x * 16) + '/' + mapping[mark.color]));
    for (const { step, note, velocity } of pattern) {
      assert.ok(Number.isInteger(step) && step >= 0 && step < 16);
      assert.ok([36, 38, 42].includes(note));
      assert.ok(Number.isInteger(velocity) && velocity >= 1 && velocity <= 127);
    }
  }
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
