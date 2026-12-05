const test = require('node:test');
const assert = require('node:assert/strict');

const browserWindow = globalThis.window = {};
require('../rhythm.js');
const rhythm = window.beatRhythm;
delete globalThis.window;

// Synthetic phrases in relative beat units. Their location on the drawing surface is arbitrary.
function row(color, y, times) {
  return times.map(time => ({ color, x: 0.137 + 0.173 * time, y }));
}

const sparse = { density: 0.04, tension: 0.25 };
const offbeats = [
  ...row('blue', 0.76, [0, 1, 2, 3]),
  ...row('red', 0.48, [1, 3]),
  ...row('yellow', 0.19, [0.5, 1.5, 2.5, 3.5])
];
const halfTime = [
  ...row('yellow', 0.74, [0, 1, 2, 3]),
  ...row('blue', 0.46, [2]),
  ...row('red', 0.20, [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5])
];

function voiceSteps(pattern, note) {
  return [...new Set(pattern.filter(event => event.note === note).map(event => event.step))];
}

test('the first sparse suggestion retains offbeat hats without filling the intervening pulses', () => {
  const [pattern] = rhythm.generate(offbeats, sparse);
  assert.deepEqual(voiceSteps(pattern, 36), [0, 4, 8, 12]);
  const hats = voiceSteps(pattern, 42);
  assert.ok(hats.length <= 4, 'extra hats at steps ' + hats.join(','));
  assert.ok(hats.filter(step => step % 4 === 2).length >= 3);
});

test('a short or swung repeated upper layer over an irregular lower layer reads as hats over kick', () => {
  const lower = row('yellow', 0.77, [0, 1.10, 3.03]);
  for (const times of [
    [1.50, 1.875, 2.25],         // short burst
    [0, 0.5, 1, 1.5],           // four even taps
    [0, 0.58, 1, 1.58],         // swung pairs
    [0, 0.60, 1, 1.60, 2, 2.60, 3]
  ]) {
    const marks = lower.concat(row('red', 0.18, times));
    assert.deepEqual(rhythm.infer(marks), { yellow: 36, red: 42 }, 'upper times ' + times.join(','));
  }
});

test('a lone snare on beat three stays the main half-time accent in the sparse suggestion', () => {
  const [pattern] = rhythm.generate(halfTime, sparse);
  const snares = pattern.filter(event => event.note === 38);
  const middle = snares.find(event => event.step === 8);
  assert.ok(middle, 'expected a midpoint snare; heard steps ' + snares.map(e => e.step).join(','));
  assert.ok(middle.velocity >= Math.max(...snares.map(e => e.velocity)) - 8);
  const competingBackbeats = [4, 12].every(step =>
    snares.some(e => e.step === step && e.velocity >= middle.velocity - 10));
  assert.equal(competingBackbeats, false);
});

test('palette names, drawing location, scale and insertion order do not change the three rhythm choices', () => {
  const colors = { blue: 'yellow', yellow: 'red', red: 'blue' };
  for (const marks of [offbeats, halfTime]) {
    const choices = rhythm.generate(marks, sparse);
    const shape = pattern => pattern.map(e => e.step + '/' + e.note).join(',');
    assert.equal(choices.length, 3);
    assert.equal(new Set(choices.map(shape)).size, 3);
    const moved = marks.map(m => ({ color: colors[m.color], x: 0.31 + 0.46 * m.x, y: 0.19 + 0.39 * m.y })).reverse();
    const originalRoles = rhythm.infer(marks);
    const expectedRoles = Object.fromEntries(Object.entries(originalRoles).map(([color, note]) => [colors[color], note]));
    assert.deepEqual(rhythm.infer(moved), expectedRoles);
    assert.deepEqual(rhythm.generate(moved, sparse), choices);
  }
});

test('density changes the number of onsets and tension changes the velocity of the underlying pulse', () => {
  const [loose] = rhythm.generate(offbeats, { density: 0.04, tension: 0.10 });
  const [dense] = rhythm.generate(offbeats, { density: 0.94, tension: 0.10 });
  const [strong] = rhythm.generate(offbeats, { density: 0.04, tension: 0.90 });
  const kickLevel = pattern => pattern.find(event => event.note === 36 && event.step === 0).velocity;
  assert.ok(dense.length > loose.length);
  assert.ok(kickLevel(strong) > kickLevel(loose));
});

test('an upper offbeat clock keeps the earlier bass downbeat when matching a performed take', t => {
  const take = (offset, kicks, snares) => ({
    kind: 'beat',
    events: [[36, kicks], [38, snares]].flatMap(([note, steps]) =>
      steps.map(step => ({ step, note, velocity: 96, offset })))
  });
  const aligned = take(.125, [0, 3, 10], [4, 12]);
  const shifted = take(.375, [1, 8, 15], [2, 10]);
  browserWindow.beatPerformances = { getPatterns: () => [shifted, aligned] };
  t.after(() => { delete browserWindow.beatPerformances; });
  const marks = [...row('red', .82, [0, .75, 2.5]), ...row('blue', .52, [1, 3]),
    ...row('yellow', .18, [.5, 1.5, 2.5, 3.5])];
  // Supply the roles so only the inferred timing distinguishes these two takes.
  const [first] = rhythm.generate(marks, { density: .45, tension: .5 }, { red: 36, blue: 38, yellow: 42 });
  const recorded = first.filter(hit => hit.offset !== undefined);
  assert.ok(recorded.length > 0);
  assert.ok(recorded.every(hit => hit.offset === .125), 'expected the take aligned to the bass downbeat');
});
