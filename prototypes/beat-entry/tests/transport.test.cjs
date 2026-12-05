const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../transport.js'), 'utf8');
const stepDuration = 0.125;

function setup() {
  const clock = Object.assign(new EventTarget(), { currentTime: 0, state: 'running' });
  const calls = [];
  let tick;
  const window = Object.assign(new EventTarget(), {
    beatDrums: {
      async enableAudio() { return clock; },
      schedule(note, velocity, time, tone) {
        if (clock.state !== 'running') return null;
        const source = new EventTarget();
        const call = { note, velocity, time, tone, source, stopped: false, ended: false };
        source.stop = () => { call.stopped = true; };
        calls.push(call);
        return source;
      }
    }
  });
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
  return { transport: window.beatTransport, window, clock, calls, advance, runThrough, audibleBefore };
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
  assert.equal(calls.filter(hit => hit.note === 42 && hit.time < 0.86).length, 2, 'unaffected sources were left scheduled');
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

test('removing the leading hit of a flam during audition keeps its unchanged trailing hit', async () => {
  const { transport, calls, runThrough, audibleBefore } = setup();
  const lead = { step: 2, note: 38, velocity: 60, offset: -0.4 };
  const tail = { step: 2, note: 38, velocity: 110, offset: 0.4 };
  await transport.play('edit', [lead, tail], 4);
  runThrough(0.25);
  transport.update('edit', [tail], 4);
  runThrough(0.39);
  assertPerformance(audibleBefore(0.4), [[38, 60, 0.225], [38, 110, 0.325]]);
  assert.equal(calls.filter(hit => hit.time < 0.4 && hit.velocity === 110).length, 1);
});

test('edits made while the audio clock is suspended are scheduled on resume', async () => {
  const { transport, clock, advance, calls, runThrough, audibleBefore } = setup();
  await transport.play('edit', [{ step: 2, note: 38, velocity: 60 }], 4);
  runThrough(0.215);
  clock.state = 'suspended';
  clock.dispatchEvent(new Event('statechange'));
  transport.update('edit', [{ step: 2, note: 36, velocity: 110 }], 4);
  advance(clock.currentTime);
  clock.state = 'running';
  clock.dispatchEvent(new Event('statechange'));
  runThrough(0.4);
  assertPerformance(audibleBefore(0.4), [[36, 110, 0.275]]);
  assert.ok(calls.find(hit => hit.note === 38).stopped);
});

test('the audio clock carries the loop through a brief foreground main-thread stall', async () => {
  const { transport, advance, audibleBefore } = setup();
  const events = [0, 1, 2, 3].map(step => ({ step, note: 42, velocity: 65 }));
  await transport.play('edit', events, 4);
  advance(0.06);
  advance(0.44);
  assertPerformance(audibleBefore(0.44), [
    [42, 65, 0.025], [42, 65, 0.15], [42, 65, 0.275], [42, 65, 0.4]
  ]);
});

test('replacing and undoing a sample changes the next hit while keeping ringing and other voices', async () => {
  const { transport, window, calls, runThrough, audibleBefore } = setup();
  const schedule = window.beatDrums.schedule;
  let kick = 'bundled';
  window.beatDrums.schedule = (note, velocity, time) => {
    const source = schedule(note, velocity, time);
    source.sound = note === 36 ? kick : 'hat';
    return source;
  };
  const events = [0, 1, 2].flatMap(step => [36, 42].map(note => ({ step, note, velocity: 90 })));
  await transport.play('edit', events, 4);
  runThrough(0.06);
  function setKick(sound) {
    kick = sound;
    window.dispatchEvent(new CustomEvent('beat-entry:sample-replaced', { detail: { note: 36 } }));
  }
  setKick('replacement');
  runThrough(0.20);
  setKick('bundled');
  runThrough(0.32);
  const kicks = audibleBefore(0.32).filter(hit => hit.note === 36);
  assert.deepEqual(kicks.map(hit => hit.source.sound), ['bundled', 'replacement', 'bundled']);
  assert.equal(calls.filter(hit => hit.note === 42 && hit.time < 0.32).length, 3);
});

test('same-slot 32nds retain separate times and tones, including a live tone edit', async () => {
  const { transport, runThrough, audibleBefore } = setup();
  const first = { step: 0, note: 36, velocity: 96 };
  const second = { ...first, offset: .5, tone: .1 };
  await transport.play('edit', [first, second], 16);
  runThrough(.04);
  transport.update('edit', [first, { ...second, tone: .92 }], 16);
  runThrough(2.1);
  const hits = audibleBefore(2.1);
  assertPerformance(hits, [[36,96,.025], [36,96,.0875], [36,96,2.025], [36,96,2.0875]]);
  assert.deepEqual(hits.map(hit => hit.tone), [undefined, .92, undefined, .92]);
});

test('loading and restoring a kit switches all upcoming voices together and leaves current tails ringing', async () => {
  const { transport, window, clock, audibleBefore } = setup();
  const schedule = window.beatDrums.schedule;
  let kit = 'original';
  window.beatDrums.schedule = (...args) => {
    const source = schedule(...args);
    source.kit = kit;
    return source;
  };
  const notes = [36,38,39,42,45,46,50,51];
  const events = [0,1,2].flatMap(step => notes.map((note, i) => ({ step, note, velocity: 60 + i })));
  await transport.play('arrangement', events, 16);
  // The current sources have started but have not sent their ended event.
  for (const [time, next] of [[.030, 'imported'], [.160, 'original']]) {
    clock.currentTime = time;
    kit = next;
    window.dispatchEvent(new Event('beat-entry:kit-loaded'));
  }
  const hits = audibleBefore(.3);
  assertPerformance(hits, events.map(e => [e.note, e.velocity, .025 + e.step * stepDuration]));
  assert.deepEqual(hits.map(hit => hit.source.kit), events.map(e => e.step === 1 ? 'imported' : 'original'));
});

test('editing a tom pickup during playback leaves the seven other TR voices intact', async () => {
  const { transport, runThrough, audibleBefore } = setup();
  const notes = [51,46,42,50,45,39,38,36];
  const phrase = notes.map((note, i) => ({ note, step: 1, offset: .5, velocity: 70 + i, tone: i / 8 }));
  await transport.play('edit', phrase, 16);
  runThrough(.04);
  transport.update('edit', phrase.filter(hit => hit.note !== 50), 16);
  runThrough(.24);
  const expected = phrase.filter(hit => hit.note !== 50);
  const heard = audibleBefore(.24);
  assertPerformance(heard, expected.map(hit => [hit.note, hit.velocity, .2125]));
  assert.deepEqual(heard.map(hit => hit.tone), expected.map(hit => hit.tone));
});
