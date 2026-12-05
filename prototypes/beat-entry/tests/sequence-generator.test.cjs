const { test } = require('node:test');
const assert = require('node:assert/strict');
globalThis.window = {};
require('../kit.js');
require('../sequence-generator.js');
const { generate } = window.beatSequence;

const hit = (step,note,velocity = 96,offset = 0) => ({step,note,velocity,offset});
const kit = [36,38,42];
const center = {density:0.5,tension:0.5};
const time = e => e.step + (e.offset ?? 0);
const outer = previews => [previews[0],previews[2]];
const lane = (events,note) => events.filter(e => e.note===note);
const has = (events,note,at) => lane(events,note).some(e => Math.abs(time(e)-at)<1e-9);
const mean = values => values.reduce((a,b)=>a+b,0)/values.length;
const sparse=[hit(0,36),hit(4,38,112),hit(8,36),hit(12,38,107)];
const grid=kit.flatMap(note=>Array.from({length:16},(_,step)=>hit(step,note,76+step%3*15)));
const full32=grid.flatMap(e=>[e,{...e,offset:0.5}]);

test('neutral middle preview exactly replays single strokes, expressive flams, and saturated 32nd patterns', () => {
  for (const input of [[hit(15,36,103,0.5)], [...sparse,hit(4,38,58,-0.17),hit(4,38,63,0.5)], full32]) {
    const original=structuredClone(input);
    const plans=[undefined,{rhythm:'swing',touch:'doubleKick'}];
    for (const plan of plans) {
      const all=generate(input,center,plan);
      for (const e of input) for (const notes of all) assert.ok(has(notes,e.note,time(e)));
      assert.equal(all[1].length,input.length);
      for (const e of input) assert.ok(all[1].some(actual => actual.note===e.note && time(actual)===time(e) && actual.velocity===e.velocity));
      assert.ok(all[1].every(e=>e.tone===undefined));
      assert.deepEqual(input,original);
    }
  }
  assert.deepEqual(generate([],center),[[],[],[]]);
});

test('left progressively reduces dense authored material, with the downbeat and snare backbeat intact', () => {
  const source=full32;
  const sparse=generate(source,{density:0,tension:.5});
  const near=generate(source,{density:.3,tension:.5});
  const original=generate(source,center);
  for(const i of [0,2]){
    assert.ok(sparse[i].length<12 && sparse[i].length<near[i].length);
    assert.ok(near[i].length<original[i].length);
    for (const note of kit) assert.ok(lane(sparse[i],note).length<lane(near[i],note).length);
    assert.ok(has(sparse[i],36,0));
    assert.ok(has(sparse[i],38,4) || has(sparse[i],38,12));
  }
  for(const notes of generate([hit(7,38,80,.5)],{density:0,tension:0})) assert.ok(has(notes,38,7.5));
});

test('right creates swung skip beats, syncopated kicks, snare comping and ghosts, and rephrases a straight eighth', () => {
  const source=[...sparse, hit(2,42,85),hit(6,42,91,0.5)];
  const right=generate(source,{density:1,tension:.5});
  for(const notes of outer(right)){
    const hats=lane(notes,42);
    assert.ok(has(hats,42,2+2/3),'authored eighth swings');
    assert.ok(has(hats,42,6.5),'explicit 32nd survives');
    const ride=lane(notes,51);
    assert.ok(ride.some(e=>e.step%4===0));
    assert.ok(ride.some(e=>[6,14].includes(e.step) && e.offset>.5));
    assert.ok(lane(notes,36).some(e=>time(e)%4!==0));
    const snares=lane(notes,38);
    assert.ok(snares.some(e=>time(e)%4!==0 && e.velocity<=55));
    assert.ok(snares.some(e=>e.velocity>=90));
  }
});

test('vertical movement independently changes attack, sample tone and double-kick arrangement', () => {
  for (const density of [0,.5,1]) {
    const acoustic=generate(sparse,{density,tension:0});
    const metal=generate(sparse,{density,tension:1});
    for(const i of [0,2]){
      assert.ok(acoustic[i].every(e=>e.tone===0));
      assert.ok(metal[i].every(e=>e.tone===1));
      const downbeat=events=>events.find(e=>e.note===36 && time(e)===0);
      assert.ok(downbeat(metal[i]).velocity-downbeat(acoustic[i]).velocity>=45);
      assert.ok(lane(metal[i],36).some(e=>e.offset===.5));
      assert.ok(!lane(acoustic[i],36).some(e=>e.offset===.5));
      assert.ok(mean(metal[i].map(e=>e.velocity))>mean(acoustic[i].map(e=>e.velocity))+12);
    }
  }
});

test('all eight bounded steering choices are deterministic and change complementary previews without changing the neutral center', () => {
  const base=generate(sparse,center);
  for(const plan of [
    {rhythm:'space'},{rhythm:'pocket'},{rhythm:'swing'},{rhythm:'broken'},
    {touch:'brush'},{touch:'drive'},{touch:'doubleKick'},
  ]) {
    const all=generate(sparse,center,plan);
    assert.deepEqual(all[1],base[1]);
    assert.notDeepEqual([all[0],all[2]],[base[0],base[2]],JSON.stringify(plan));
    assert.deepEqual(generate(sparse,center,plan),all);
  }
  assert.deepEqual(generate(sparse,center,{touch:'natural'}),base);
  assert.deepEqual(generate(sparse,center,{rhythm:'anything-else',touch:'anything-else'}),base);
  const edge={density:1,tension:1};
  assert.notDeepEqual(generate(sparse,edge,{rhythm:'space',touch:'brush'})[2],generate(sparse,edge)[2]);
});

test('available performed MIDI can add original flams, and matching uses audible 32nd positions', () => {
  let reads=0;
  const early=[hit(2,36,90,0),hit(4,42,80,.14),hit(4,42,35,.28)];
  const late=[hit(2,36,88,.5),hit(4,42,100,-.06),hit(4,42,51,.16)];
  const donor=events=>({kind:'beat',get events(){reads++;return events;}});
  const library=[donor(early),donor(late),{kind:'fill',events:[hit(4,42,1)]}];
  window.beatPerformances={getPatterns:()=>library};
  try {
    for(const [offset,expected] of [[0,early],[.5,late]]) {
      const source=[hit(2,36,96,offset)];
      const all=generate(source,center);
      assert.deepEqual(all[0].filter(e=>e.step===4 && e.note===42),expected.slice(1));
      assert.deepEqual(all[1],source);
    }
    generate(sparse,{density:1,tension:1});
    assert.equal(reads,2);
  } finally {delete window.beatPerformances;}
});

test('sorted, playable and reversible across the pad, without duplicate scheduled onsets in a full grid', () => {
  for(const source of [[hit(2,36)],sparse,full32]){
    for(const density of [0,.3,.5,.8,.875,1]) for(const tension of [0,.5,1]){
      const d={density,tension}; const all=generate(source,d);
      assert.deepEqual(generate(source.slice().reverse(),d),all);
      assert.equal(new Set(all.map(a=>JSON.stringify(a))).size,3);
      for(const notes of all){
        let last=-1;
        const seen=new Set();
        for(const e of notes){
          assert.ok(time(e)>=0 && time(e)<16);
          assert.ok(Number.isInteger(e.velocity) && e.velocity>=1 && e.velocity<=127);
          const order=e.step*128+e.note;
          assert.ok(order>=last);last=order;
          const key=e.note+'/'+time(e).toFixed(8);
          assert.ok(!seen.has(key),key+' unexpectedly doubled');
          seen.add(key);
        }
      }
    }
  }
});

test('all eight TR lanes retain velocities and independent 32nd hits at center; chill thins each lane', () => {
  const notes=window.beatKit.map(voice=>voice.note);
  assert.deepEqual(new Set(notes), new Set([36,38,39,45,50,42,46,51]));
  const input=notes.flatMap(note=>Array.from({length:32},(_,i)=>hit(Math.floor(i/2),note,65+(i+note)%49,(i%2)/2)));
  const exact=generate(input,center)[1];
  assert.equal(exact.length,256);
  for(const e of input) assert.ok(exact.some(a=>a.note===e.note && time(a)===time(e) && a.velocity===e.velocity));
  for(const take of outer(generate(input,{density:0,tension:.25}))) {
    assert.ok(take.length<20);
    for(const n of notes) assert.ok(lane(take,n).length>0 && lane(take,n).length<=3);
  }
});

test('a lean pattern adds no stray claps or tom fills; a written TR fill can descend to the low tom', () => {
  for(const density of [0,.5,1]) for(const notes of outer(generate([hit(0,36)],{density,tension:.5}))) {
    assert.ok(notes.every(e=>[36,38,42,51].includes(e.note)));
    if(density===1) assert.ok(lane(notes,51).some(e=>e.offset>.5));
  }
  const source=[hit(0,36),hit(4,39),hit(12,50),hit(6,46)];
  const [,,answer]=generate(source,{density:1,tension:.5});
  assert.ok(has(answer,39,4) && has(answer,50,12));
  assert.equal(lane(answer,38).length,0);
  assert.ok(lane(answer,45).some(e=>time(e)>12));
  for(const e of lane(answer,46)) assert.ok(!has(answer,42,time(e)));
});

test('extra GM voices participate in donor matching and retain the picked tom performance', () => {
  const source=[hit(0,45),hit(8,36)];
  const notes=[hit(15,45,83,-.21),hit(15,45,69,.13)];
  const wrong={kind:'beat', events:[hit(0,50),hit(8,36),hit(15,45,30,.25)]};
  const right={kind:'beat', events:[...source,...notes]};
  window.beatPerformances={getPatterns:()=>[wrong,right]};
  try {
    const results=generate(source,center);
    assert.deepEqual(results[0].filter(e=>e.note===45&&e.step===15),notes);
    assert.deepEqual(results[1],source);
  } finally { delete window.beatPerformances; }
});
