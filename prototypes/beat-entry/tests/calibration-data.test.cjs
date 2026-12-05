const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => readFileSync(path.join(__dirname, '..', name), 'utf8');
const dataModule = source('calibration-data.js');
const plain = value => JSON.parse(JSON.stringify(value));

class MemoryStorage {
  records = new Map();
  get length() { return this.records.size; }
  key(index) { return [...this.records.keys()][index] ?? null; }
  getItem(key) { return this.records.get(key) ?? null; }
  setItem(key, value) {
    if (this.quotaExceeded) throw new Error('QuotaExceededError');
    this.records.set(key, value);
  }
}

function launch(storage = new MemoryStorage(), instant = '2026-12-05T03:44:41.123Z') {
  const context = vm.createContext({
    window: { localStorage: storage, crypto: webcrypto },
    Date: class extends Date { constructor() { super(instant); } }
  });
  vm.runInContext(dataModule, context);
  return { data: context.window.beatCalibrationData, context };
}

function input(data, i = 0) {
  const hit = { step: 0, note: 36, velocity: 99, offset: .037 };
  return {
    reference: data.references[i],
    marks: [{color:'red', x:.923157, y:.089767}, {color:'blue', x:.19, y:.81}, {color:'red', x:.923157, y:.089767}],
    direction: {density:.7152, tension:.035},
    mapping: {red:36, blue:38},
    candidates: [[hit], [{...hit, offset:-.09}, {...hit, velocity:42, offset:.06}], [{step:12, note:38, velocity:89}]]
  };
}

test('four original one-bar references decode to their exported notes, velocities, and timing', () => {
  const { data, context } = launch();
  vm.runInContext(source('performances.js'), context);
  const refs = data.references;
  assert.ok(refs.length >= 4);
  assert.equal(new Set(refs.map(ref => ref.id)).size, refs.length);
  assert.equal(new Set(refs.map(ref => JSON.stringify(ref.events.map(e => [e.step, e.note])))).size, refs.length);
  for (const ref of refs) {
    assert.equal(ref.bpm, 120);
    assert.equal(ref.steps, 16);
    assert.deepEqual(plain(ref.timeSignature), [4, 4]);
    assert.match(ref.author, /original programmed/);
    const bytes = Buffer.from(ref.midiBytes);
    assert.equal(bytes.toString('ascii', 0, 4), 'MThd');
    assert.equal(bytes.readUInt16BE(12), ref.ppq);
    assert.equal(bytes.readUInt32BE(18), bytes.length - 22);
    assert.deepEqual([...bytes.subarray(22, 29)], [0, 255, 81, 3, 7, 161, 32]); // 500,000 μs/quarter
    const bars = context.window.beatPerformances.parseMidi(bytes, {name:ref.id, kind:'beat'});
    assert.equal(bars.length, 1);
    assert.equal(bars[0].bar, 0);
    const tickEvents = events => plain(events.map(e =>
      [Math.round((e.step + (e.offset ?? 0)) * ref.ppq / 4), e.note, e.velocity]
    )).sort((a,b) => a[0] - b[0] || a[1] - b[1]);
    assert.deepEqual(tickEvents(bars[0].events), tickEvents(ref.events));
  }
});

test('durable portable JSON captures the generator, full reference, ordered gestures and all three results', () => {
  const { data, context } = launch();
  context.window.beatPerformances = {getPatterns: () => [{id:'fixture-only:beat:0'}]};
  const trial = input(data);
  const expected = plain(trial);
  const saved = data.saveTrial(trial);
  const exported = plain(data.exportLog());
  assert.equal(exported.schema, 'beat-entry.calibration');
  assert.equal(exported.schemaVersion, 1);
  assert.ok(exported.units.offset);
  assert.equal(exported.trials.length, 1);
  const [record] = exported.trials;
  assert.equal(record.id, saved.id);
  assert.equal(record.timestamp, '2026-12-05T03:44:41.123Z');
  assert.deepEqual(record.reference, expected.reference);
  assert.deepEqual(record.direction, expected.direction);
  assert.deepEqual(record.mapping, expected.mapping);
  assert.deepEqual(record.marks, expected.marks.map((m, order) => ({...m, order})));
  assert.deepEqual(record.candidates, expected.candidates);
  assert.deepEqual(record.settings.performancePatternIds, ['fixture-only:beat:0']);
  const rhythm = source('rhythm.js');
  const blob = createHash('sha1').update('blob ' + Buffer.byteLength(rhythm) + '\0').update(rhythm).digest('hex');
  assert.equal(record.settings.generatorGitBlob, blob);
  trial.marks[0].x = 0;
  trial.candidates[0][0].velocity = 1;
  saved.direction.tension = 1;
  assert.deepEqual(plain(data.listTrials()), exported.trials);
});

test('independent tabs append at the same instant and reload restores every trial in chronological order', () => {
  const store = new MemoryStorage();
  store.setItem('other-app', 'unrelated');
  const one = launch(store).data, two = launch(store).data;
  const a = one.saveTrial(input(one)), b = two.saveTrial(input(two, 1)), c = one.saveTrial(input(one, 2));
  const older = launch(store, '2026-12-04T23:59:59.999Z').data;
  const d = older.saveTrial(input(older, 3));
  const ids = plain(launch(store).data.listTrials()).map(trial => trial.id);
  assert.equal(store.length, 5);
  assert.equal(ids[0], d.id);
  assert.deepEqual(new Set(ids), new Set([a.id,b.id,c.id,d.id]));
  assert.ok(ids.indexOf(a.id) < ids.indexOf(c.id));
});

test('failed validation or storage persistence preserves all earlier records and reports failure', () => {
  const storage = new MemoryStorage(), { data } = launch(storage);
  const first = data.saveTrial(input(data));
  const expected = plain(data.exportLog());
  assert.throws(() => data.saveTrial({...input(data), candidates:[[]]}), /Incomplete/);
  assert.throws(() => data.saveTrial({...input(data), marks:[{color:'red',x:NaN,y:0}]}), /Invalid/);
  storage.quotaExceeded = true;
  assert.throws(() => data.saveTrial(input(data, 1)), /Quota/);
  assert.deepEqual(plain(launch(storage).data.exportLog()), expected);
  assert.equal(data.listTrials()[0].id, first.id);
});
