const { test } = require('node:test');
const assert = require('node:assert/strict');
globalThis.window = {};
require('../sequence-generator.js');
const { generate } = window.beatSequence;

const hit = (step, note, velocity = 96, offset = 0) => ({ step, note, velocity, offset });
const kit = [36, 38, 42];
const anchors = [hit(0,36,109), hit(7,36,91,-0.1), hit(4,38,110), hit(12,38,106), hit(2,42,76)];
const allCells = kit.flatMap(note => Array.from({length:16}, (_,step) => hit(step,note)));
const neutral = { density:0.5, tension:0.5 };
const lane = (events, note) => events.filter(e => e.note === note);

function validate(variants, source) {
  assert.equal(variants.length,3);
  assert.equal(new Set(variants.map(pattern => JSON.stringify(pattern))).size,3);
  for (const result of variants) {
    let previous=-1;
    for (const event of result) {
      assert.ok(kit.includes(event.note));
      assert.ok(Number.isInteger(event.step) && event.step>=0 && event.step<16);
      assert.ok(Number.isInteger(event.velocity) && event.velocity>0 && event.velocity<=127);
      assert.ok(event.step+event.offset>=0 && event.step+event.offset<16);
      const order = event.step*128+event.note;
      assert.ok(order>=previous); previous=order;
    }
    for (const e of source) assert.ok(result.some(r => r.step===e.step && r.note===e.note));
  }
}

test('one-hit, sparse, and saturated grids retain all anchors and generate distinct deterministic takes', () => {
  for (const source of [[hit(13,38)],anchors,allCells]) {
    for (const density of [0, 0.5, 1]) {
      for (const tension of [0, 0.5, 1]) {
        const direction = {density,tension};
        const results = generate(source,direction);
        validate(results,source);
        assert.deepEqual(generate(source.slice().reverse(),direction),results);
      }
    }
  }
  assert.deepEqual(generate([],neutral),[[],[],[]]);
  assert.deepEqual(generate([hit(-1,36),hit(4,92)],neutral),[[],[],[]]);
});

test('first option preserves entered velocity, timing and flams at center and changes reversibly', () => {
  const flam = [...anchors,hit(4,38,40,-0.27)];
  const original = structuredClone(flam);
  const centered = generate(flam,neutral);
  for (const e of flam) assert.ok(centered[0].some(r => r.step===e.step && r.note===e.note &&
    r.velocity===e.velocity && r.offset===e.offset));
  generate(flam,{density:1,tension:1});
  assert.deepEqual(flam,original);
  assert.deepEqual(generate(flam,neutral),centered);
  const closest = generate(flam,{density:0,tension:0.5})[0];
  assert.equal(closest.length,flam.length);
});

test('complexity alone expands kick, snare and hat rhythms on sparse and already-full inputs', () => {
  for (const source of [[hit(0,36)],anchors,allCells]) {
    const low = generate(source,{density:0,tension:0.5});
    const high = generate(source,{density:1,tension:0.5});
    for (let i=0;i<3;i++) {
      for (const note of kit) {
        const a=lane(low[i],note), b=lane(high[i],note);
        assert.ok(b.length>a.length,'more sounds independently on lane '+note);
        assert.ok(b.some(e => e.offset===-0.5),'32nd pickup on lane '+note);
        if (source!==allCells) {
          assert.ok(new Set(b.map(e=>e.step)).size>new Set(a.map(e=>e.step)).size);
          if (note!==42) assert.ok(b.some(e=>e.step%4!==0),'bass/snare syncopation');
        }
      }
      assert.equal(new Set(lane(high[i],42).map(e=>e.step)).size,16);
    }
  }
});

test('aggression accentuates attack and introduces quiet snare grace hits at a fixed density', () => {
  const soft=generate(anchors,{density:0.5,tension:0});
  const hard=generate(anchors,{density:0.5,tension:1});
  for (let i=0;i<3;i++) {
    for (const anchor of anchors) {
      const find = result => result.find(e => e.step===anchor.step && e.note===anchor.note && e.offset===anchor.offset);
      assert.ok(find(hard[i]).velocity - find(soft[i]).velocity>=40);
    }
    assert.ok(!soft[i].some(e => e.note===38 && e.offset===-0.32));
    const grace = hard[i].find(e => e.note===38 && e.offset===-0.32);
    assert.ok(grace && hard[i].some(e => e.note===38 && e.step===grace.step && e.velocity>grace.velocity+40));
    assert.deepEqual(lane(hard[i],36).map(e=>e.step), lane(soft[i],36).map(e=>e.step));
    assert.deepEqual(lane(hard[i],42).map(e=>e.step), lane(soft[i],42).map(e=>e.step));
  }
});

test('temporal and instrumental overlap chooses a matching beat and preserves all donated hits in an added cell', () => {
  const wrong = {kind:'beat',events:[hit(1,38),hit(9,38),hit(6,42,10,0.24)]};
  const donorCell = [hit(8,42,81,-0.15),hit(8,42,52,0.09)];
  const right = {kind:'beat',events:[...anchors,...donorCell]};
  const fill = {kind:'fill',events:[...anchors,hit(8,42,1,-0.2)]};
  window.beatPerformances={getPatterns:()=>[fill,wrong,right]};
  try {
    const near=generate(anchors,neutral)[0];
    assert.deepEqual(near.filter(e => e.step===8 && e.note===42),donorCell);
    assert.ok(!near.some(e => e.velocity===1));
  } finally { delete window.beatPerformances; }
});

test('a beat consisting entirely of entered cells supplies articulation to neutral taps and retains expressive input', () => {
  const input = [hit(0,36), hit(4,38,119), hit(6,42,96,0.17), hit(12,38)];
  const flam = [hit(12,38,48,-0.19), hit(12,38,116,0.06)];
  const recording = [hit(0,36,112,0.12), hit(4,38,89,0.04), hit(6,42,84,0.11), ...flam];
  let reads=0;
  const library = [{ kind:'beat', get events() { reads++; return recording; } }];
  window.beatPerformances = { getPatterns: () => library };
  try {
    const results = generate(input,neutral);
    const near=results[0];
    assert.deepEqual(near.filter(e=>e.step===12 && e.note===38),flam);
    assert.deepEqual(near.find(e=>e.step===0 && e.note===36),recording[0]);
    assert.deepEqual(near.find(e=>e.step===4 && e.note===38),input[1]);
    assert.deepEqual(near.find(e=>e.step===6 && e.note===42),input[2]);
    validate(generate(allCells,neutral),allCells);
    generate(allCells,{density:0.83,tension:0.45});
    generate(input,{density:0.27,tension:0.19});
    assert.equal(reads,1,'pad moves on the same library do not rebuild donor cells');
  } finally { delete window.beatPerformances; }
});
