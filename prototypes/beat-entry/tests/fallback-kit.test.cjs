// The sampler adapter keeps original MIDI strike times/strengths while mapping
// only voices represented by the Notorious preset. No licensed audio fixtures.
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');

const source = readFileSync(require.resolve('../fallback-kit.js'), 'utf8');
function adapter(reader, player) {
  const window = {beatmakerKit: reader, beatDrums: player};
  runInNewContext(source, {window});
  return window.beatFallbackKit;
}

test('passes the local ZIP to the existing verifier and all original trim/gain data to the player', async () => {
  const archive = new Blob(['synthetic file picker input']);
  const entries = [{note: 36, bytes: new ArrayBuffer(4), volume: 0.63, start: 0.12, end: 0.78}];
  let installed = 0;
  const context = {};
  const kit = adapter(
    {read: async file => { assert.equal(file, archive); return entries; }},
    {
      setKit: async samples => { assert.equal(samples, entries); installed++; return true; },
      enableAudio: async () => context,
    },
  );
  assert.equal(await kit.load(archive), true);
  assert.equal(await kit.load([archive]), true);
  assert.equal(installed, 2);
  assert.equal(await kit.enableAudio(), context);
  await assert.rejects(kit.load([]), /Choose the original/);
  await assert.rejects(kit.load([archive, archive]), /Choose the original/);
});

test('a rejected ZIP never installs partial samples; a superseded read cannot replace the newer choice', async () => {
  const old = new Blob(['old']), latest = new Blob(['new']), bad = new Blob(['bad']);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const installed = [];
  const kit = adapter({
    read: async file => {
      if (file === bad) throw new Error('Invalid ZIP');
      return file === old ? pending : file;
    },
  }, {setKit: async sample => { installed.push(sample); return true; }});
  const first = kit.load(old);
  assert.equal(await kit.load(latest), true);
  release(old);
  assert.equal(await first, false);
  await assert.rejects(kit.load(bad), /Invalid ZIP/);
  assert.deepEqual(installed, [latest]);
});

test('maps GM/TD-11 drums to actual kit voices and preserves MIDI strike timing and velocity', () => {
  const calls = [], voice = {stop() {}};
  const kit = adapter(null, {schedule: (...args) => {calls.push(args); return voice;}});
  const mapping = [
    [36, [35, 36]],
    [38, [37, 38, 39, 40]],
    [42, [22, 26, 42, 44, 46]],
    [51, [51, 53, 59]],
  ];
  const supported = new Set(mapping.flatMap(([, keys]) => keys));
  for (const [pad, keys] of mapping) {
    for (const key of keys) {
      const velocity = key + 12, time = 3 + key / 12000;
      assert.equal(kit.schedule(key, velocity, time), voice);
      assert.deepEqual(calls.at(-1), [pad, velocity, time]);
    }
  }
  const scheduled = calls.length;
  for (let key = 0; key < 128; key++) {
    if (!supported.has(key)) assert.equal(kit.schedule(key, 100, 2.125), null);
  }
  assert.equal(calls.length, scheduled);
});
