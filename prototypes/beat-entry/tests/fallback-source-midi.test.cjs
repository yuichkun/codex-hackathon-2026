// Synthetic MIDI events check source-bar timing without distributing a performance library.
const test = require('node:test');
const assert = require('node:assert/strict');
globalThis.window = {};
require('../performances.js');
const { parseSourceBars, parseMidi } = window.beatPerformances;
delete globalThis.window;

function file(...tracks) {
  function chunk(tag, data) {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    return Buffer.concat([Buffer.from(tag), size, Buffer.from(data)]);
  }
  return Buffer.concat([
    chunk('MThd', [0, tracks.length > 1 ? 1 : 0, 0, tracks.length, 0, 24]),
    ...tracks.map(track => chunk('MTrk', [...track, 0, 0xff, 0x2f, 0])),
  ]);
}
const options = { name: 'Example/Live.mid', kind: 'fill' };
const tempo = (delta, micros) => [delta, 0xff, 0x51, 3, micros >> 16, (micros >> 8) & 255, micros & 255];

test('source bars integrate tempos across tracks and retain raw articulations, flams and velocity', () => {
  const midi = file(
    [0, 0x90, 38, 99],
    [21, 0x99, 40, 35, 1, 38, 121, 0, 38, 32, 26, 60, 70, 27, 94, 120,
      21, 36, 100, 0, 36, 0, 36, 70, 1, 0x81, 30, 42, 80],
    [...tempo(24, 1000000), ...tempo(48, 250000), ...tempo(48, 750000)],
  );
  const bars = parseSourceBars(midi, options);
  assert.deepEqual(bars.map(p => [p.bar, p.source, p.kind, p.durationSeconds]), [
    [0, options.name, 'fill', 2.75], [1, options.name, 'fill', 2.5], [3, options.name, 'fill', 3],
  ]);
  assert.deepEqual(bars.map(p => p.id), [0, 1, 3].map(n => 'midi:Example%2FLive.mid#' + n));
  assert.deepEqual(bars.flatMap(p => p.events.map(e => [e.note, e.sourceNote, e.velocity])), [
    [38, 40, 35], [38, 38, 121], [38, 38, 32], [60, 60, 70], [94, 94, 120],
    [36, 36, 100], [70, 70, 1], [42, 42, 80],
  ]);
  const times = bars.flatMap(p => p.events.map(e => e.seconds));
  [21/48, 22/48, 22/48, 1.5, 2.53125, 0, 0.625, 0.0625].forEach((expected, i) => {
    assert.ok(Math.abs(expected - times[i]) < 1e-12);
  });
  assert.deepEqual(bars.flatMap(p => p.events.map(e => Math.round((16 * p.bar + e.step + e.offset) * 6))),
    [21, 22, 22, 48, 75, 96, 132, 290]);
  assert.deepEqual(parseMidi(midi, options)[0].events.map(e => e.note), [38, 38, 38]);
});

test('unknown drum articulations play at the default tempo under the same channel and meter rules', () => {
  const gm = file([12, 0x99, 70, 19]);
  assert.deepEqual(parseSourceBars(gm, options)[0].events, [
    { step: 2, offset: 0, note: 70, sourceNote: 70, velocity: 19, seconds: 0.25 },
  ]);
  assert.equal(parseSourceBars(gm, options)[0].durationSeconds, 2);
  assert.throws(() => parseMidi(gm, options), /drum/);
  const together = file([0, 0x99, 51, 70, 0, 36, 95]);
  assert.deepEqual(parseSourceBars(together, options)[0].events.map(e => e.sourceNote), [51, 36]);
  assert.deepEqual(parseMidi(together, options)[0].events.map(e => e.note), [36, 51]);
  assert.equal(parseSourceBars(file([0, 0x95, 70, 40]), options)[0].events[0].sourceNote, 70);
  assert.throws(() => parseSourceBars(file([0, 0x90, 36, 80, 0, 0x91, 42, 60]), options), /channel/);
  assert.throws(() => parseSourceBars(file([0, 0x90, 92, 80]), options), /channel/);
  assert.throws(() => parseSourceBars(file([0, 0xff, 0x58, 4, 3, 2, 24, 8, 0, 0x99, 36, 80]), options), /4\/4/);
  assert.throws(() => parseSourceBars(file([...tempo(0, 0), 0, 0x99, 36, 80]), options), /tempo/);
});
