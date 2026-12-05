// Small fixtures exercise ranking and archive validation without bundling any performance data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const context = vm.createContext({ window: {}, crypto: globalThis.crypto });
  for (const name of ['fallback-kit', 'groove-examples', 'fallback-retrieval']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', name + '.js'), 'utf8'), context);
  }
  return context.window;
}

const hit = (step, sourceNote, offset = 0) => ({
  step, sourceNote, offset, note: sourceNote, velocity: 76, seconds: (step + offset) * 0.125,
});
const bar = (source, events) => ({ source, events, bar: 4, kind: 'beat', durationSeconds: 2, id: 'fixture-' + source });

test('ranks by audible voices and performed onsets, retaining the original bar, flams and velocities', async () => {
  const env = setup();
  const close = bar('a.mid', [hit(0, 35, 0.09), hit(4, 40, -0.1), hit(4, 38, 0.07), hit(12, 48)]);
  const additional = bar('b.mid', [hit(0, 36), hit(4, 38), hit(13, 53)]);
  const misplaced = bar('c.mid', [hit(0, 36), hit(4, 40, 0.5)]);
  const unrelated = bar('d.mid', [hit(8, 46)]);
  const silent = bar('silent.mid', [hit(0, 48)]);
  env.loadGrooveExamples = async ({ file, sourceBars }) => {
    assert.equal(file, 'chosen archive');
    assert.equal(sourceBars, true);
    return [silent, unrelated, misplaced, additional, close];
  };
  const retrieval = env.beatFallbackRetrieval;
  await retrieval.load('chosen archive');
  const results = retrieval.nearest([{ step: 0, note: 36 }, { step: 4, note: 38 }]);
  assert.deepEqual(Array.from(results, r => r.source), ['a.mid', 'b.mid', 'c.mid']);
  assert(results[0].score > results[1].score && results[1].score > results[2].score);
  assert.equal(results[0].events, close.events);
  assert.equal(results[0].durationSeconds, close.durationSeconds);
  assert.equal(results[0].bar, close.bar);
  assert.equal(results[0].attribution.license, 'CC BY 4.0');
  assert.equal(retrieval.nearest([{ step: 0, note: 48 }]).length, 0);
  assert.equal(retrieval.nearest([]).length, 0);
});

test('an unrelated local ZIP is rejected before any MIDI is parsed or fetched', async () => {
  const env = setup();
  await assert.rejects(env.beatFallbackRetrieval.load(new Blob(['other file'])), /checksum mismatch/);
  assert.equal(env.beatFallbackRetrieval.nearest([{ step: 0, note: 36 }]).length, 0);
});

test('rejects the larger audio archive without reading its bytes', async () => {
  const env = setup();
  let reads = 0;
  const audioArchive = { size: 4_760_000_000, async arrayBuffer() { reads++; } };
  await assert.rejects(env.beatFallbackRetrieval.load(audioArchive), /MIDI-only ZIP/);
  assert.equal(reads, 0);
});

test('a slow download cannot replace the file selected after it started', async () => {
  const env = setup();
  let completeDownload;
  const oldBar = bar('old.mid', [hit(0, 36)]);
  const newBar = bar('new.mid', [hit(0, 36)]);
  env.loadGrooveExamples = ({ file }) => file ? Promise.resolve([newBar])
    : new Promise(resolve => { completeDownload = resolve; });
  const retrieval = env.beatFallbackRetrieval;
  const slow = retrieval.load();
  assert.deepEqual(await retrieval.load('selected file'), [newBar]);
  completeDownload([oldBar]);
  assert.equal((await slow).length, 0);
  assert.equal(retrieval.nearest([{ step: 0, note: 36 }])[0].source, 'new.mid');
});
