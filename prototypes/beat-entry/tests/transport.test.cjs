const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../transport.js'), 'utf8');
const stepDuration = 0.125;

function setup() {
  const clock = { currentTime: 0 };
  const calls = [];
  let tick;
  const window = {
    addEventListener() {},
    beatDrums: {
      async enableAudio() { return clock; },
      schedule(note, velocity, time) {
        const source = new EventTarget();
        const call = { note, velocity, time, source, stopped: false, ended: false };
        source.stop = () => { call.stopped = true; };
        calls.push(call);
        return source;
      }
    }
  };
  runInNewContext(source, {
    window,
    setInterval(callback) { tick = callback; return 1; },
    clearInterval() { tick = null; }
  });
  function advance(time) {
    clock.currentTime = time;
    for (const call of calls) {
      if (!call.ended && call.time + 0.005 <= time) {
        call.ended = true;
        call.source.dispatchEvent(new Event('ended'));
      }
    }
    tick?.();
  }
  function runThrough(end) {
    for (let t = clock.currentTime + 0.02; t < end; t += 0.02) advance(t);
    advance(end);
  }
  function audibleBefore(end) {
    return calls.filter(hit => !hit.stopped && hit.time < end).sort((a, b) => a.time - b.time);
  }
  return { transport: window.beatTransport, calls, runThrough, audibleBefore };
}

function assertPerformance(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    const [note, velocity, time] = expected[i];
    assert.deepEqual([actual[i].note, actual[i].velocity], [note, velocity]);
    assert.ok(Math.abs(actual[i].time - time) < 1e-9, `expected ${time}, heard ${actual[i].time}`);
  }
}

test('a pickup, legacy grid hit, and performed velocities repeat on the audio clock across loop seams', async () => {
  const { transport, runThrough, audibleBefore } = setup();
  const events = [
    { step: 0, offset: -0.4, note: 36, velocity: 87 },
    { step: 0, note: 42, velocity: 49 },
    { step: 1, offset: 0.32, note: 38, velocity: 112 },
    { step: 3, offset: 0.45, note: 42, velocity: 31 }
  ];
  await transport.play('candidate', events, 4);
  runThrough(1.01);
  const expected = [];
  // The first pickup starts at 25 ms. The straight downbeat follows 0.4 steps later.
  for (let cycle = 0; cycle < 2; cycle++) {
    for (const e of events) {
      expected.push([e.note, e.velocity, 0.075 + (cycle * 4 + e.step + (e.offset ?? 0)) * stepDuration]);
    }
  }
  assertPerformance(audibleBefore(1.02), expected);
});

test('live offset edits crossing the playhead produce each hit once with the applicable velocity', async () => {
  const { transport, calls, runThrough, audibleBefore } = setup();
  const original = [
    { step: 2, offset: -0.4, note: 36, velocity: 70 },
    { step: 2, offset: 0.4, note: 38, velocity: 33 },
    { step: 2, offset: 0, note: 42, velocity: 62 }
  ];
  await transport.play('edit', original, 4);
  runThrough(0.25);
  const edited = [
    { step: 2, offset: 0.4, note: 36, velocity: 52 },
    { step: 2, offset: -0.4, note: 38, velocity: 101 },
    original[2]
  ];
  transport.update('edit', edited, 4);
  transport.update('edit', edited, 4);
  runThrough(0.85);
  assertPerformance(audibleBefore(0.86), [
    [36, 70, 0.225], [38, 101, 0.255], [42, 62, 0.275],
    [38, 101, 0.725], [42, 62, 0.775], [36, 52, 0.825]
  ]);
  assert.equal(calls.filter(hit => hit.note === 42).length, 2, 'unaffected sources were left scheduled');
});

test('an offset-only edit reschedules an upcoming loop pickup at its new performed time', async () => {
  const { transport, calls, runThrough, audibleBefore } = setup();
  const kick = { step: 0, note: 36, velocity: 78, offset: -0.24 };
  await transport.play('arrangement', [kick], 4);
  runThrough(0.45);
  transport.update('arrangement', [{ ...kick, offset: -0.4 }], 4);
  runThrough(1.02);
  assertPerformance(audibleBefore(1.02), [[36, 78, 0.025], [36, 78, 0.505], [36, 78, 1.005]]);
  assert.equal(calls.filter(hit => hit.stopped).length, 1);
});

test('source-bar ownership preserves a 15.9-step hit at 15.9 and 31.9', async () => {
  const { transport, runThrough, audibleBefore } = setup();
  const ending = { step: 15, offset: 0.9, note: 38, velocity: 95 };
  await transport.play('region', [ending], 16);
  runThrough(4.04);
  assertPerformance(audibleBefore(4.04), [
    [38, 95, 0.025 + 15.9 * stepDuration],
    [38, 95, 0.025 + 31.9 * stepDuration]
  ]);
});

test('a same-note flam keeps both offsets and both velocities', async () => {
  const { transport, runThrough, audibleBefore } = setup();
  const flam = [
    { step: 2, note: 38, offset: -0.23, velocity: 40 },
    { step: 2, note: 38, offset: 0.17, velocity: 101 }
  ];
  await transport.play('edit', flam, 4);
  runThrough(0.31);
  assertPerformance(audibleBefore(0.32), [
    [38, 40, 0.025 + 1.77 * stepDuration], [38, 101, 0.025 + 2.17 * stepDuration]
  ]);
});
