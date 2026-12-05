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
  for(let i=0;i<3;i++){
    assert.ok(sparse[i].length<12 && sparse[i].length<near[i].length);
    assert.ok(near[i].length<original[i].length);
    for (const note of kit) assert.ok(lane(sparse[i],note).length<lane(near[i],note).length);
    assert.ok(has(sparse[i],36,0));
    assert.ok(has(sparse[i],38,4) || has(sparse[i],38,12));
  }
  for(const notes of generate([hit(7,38,80,.5)],{density:0,tension:0})) assert.ok(has(notes,38,7.5));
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
  for(const take of generate(input,{density:0,tension:.25})) {
    assert.ok(take.length<32);
    for(const n of notes) assert.ok(lane(take,n).length>0 && lane(take,n).length<=6);
  }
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

const reference = [hit(0,36),hit(4,38),hit(8,36),hit(12,38)];
const densities = [.1,.35,.6,.9];
const patternsAt = (input,x,y,plan) => generate(input,{density:x,tension:y},plan);

test('jazz carries a four-quarter ride with late skips, feathered kick and backbeat across every density tier', () => {
  for (const x of densities) for (const phrase of patternsAt(reference,x,.05)) {
    for (const t of [0,4,8,12]) assert.ok(has(phrase,51,t));
    assert.ok([6+2/3,14+2/3].some(t=>has(phrase,51,t)));
    assert.ok(has(phrase,38,4) && has(phrase,38,12));
    assert.ok(phrase.every(e=>[36,38,51].includes(e.note) && e.velocity<95));
    if (x>=.6) {
      assert.ok(lane(phrase,38).some(e=>e.velocity<51 && time(e)%4!==0));
      assert.ok(lane(phrase,36).some(e=>time(e)%4!==0));
    }
  }
});

test('metal repeats straight kick/cymbal chugs into rests, adds foot doubles, and supports an explicit half-time backbeat', () => {
  for (const x of densities) for (const phrase of patternsAt(reference,x,.95)) {
    assert.ok(phrase.every(e=>[36,38,42].includes(e.note) && Number.isInteger(time(e)*2)));
    assert.ok(phrase.every(e=>time(e)<15));
    for (const t of [4,12]) assert.ok(has(phrase,38,t));
    if (x>=.75) assert.ok(lane(phrase,36).some(e=>time(e)%1===.5));
  }
  const [riff] = patternsAt(reference,.1,.95);
  for (const t of [0,2,8,10]) assert.ok(has(riff,36,t) && has(riff,42,t));
  assert.ok(!riff.some(e=>time(e)>4 && time(e)<8));
  assert.ok(!riff.some(e=>time(e)>12));
  assert.ok(mean(riff.filter(e=>e.note===36).map(e=>e.velocity)) >
    mean(patternsAt(reference,.1,.05)[0].filter(e=>e.note===36).map(e=>e.velocity))+30);
  const halfTime=[hit(0,36),hit(8,38,120)];
  for(const phrase of patternsAt(halfTime,.9,.95)) {
    assert.ok(has(phrase,38,8));
    assert.ok(!has(phrase,38,4) && !has(phrase,38,12));
  }
});

test('density tiers build on the same phrase, adding work to the feet, backbeat, and clock independently of style', () => {
  for (const y of [.05,.47,.95]) for(const plan of [{},{rhythm:'broken',touch:'brush'},{rhythm:'swing',touch:'doubleKick'}]) {
    const points=densities.map(x=>patternsAt(reference,x,y,plan));
    for(let variant=0;variant<3;variant++) {
      for(let i=1;i<points.length;i++) {
        const prev=points[i-1][variant], next=points[i][variant];
        assert.ok(next.length>prev.length);
        assert.ok(prev.every(e=>has(next,e.note,time(e))));
      }
      for(const note of [36,38,y<.35 ? 51 : 42]) {
        assert.ok(lane(points[3][variant],note).length>lane(points[0][variant],note).length);
      }
    }
  }
  const space=patternsAt(reference,.9,.05,{rhythm:'space'})[0];
  const pocket=patternsAt(reference,.9,.05,{rhythm:'pocket'})[0];
  assert.ok(lane(space,38).length < lane(pocket,38).length);
});

test('written quarter/eighth timekeepers adopt the selected groove while expressive strokes remain authored', () => {
  for (const spacing of [2,4]) {
    const hats=Array.from({length:16/spacing},(_,i)=>hit(i*spacing,42));
    const input=[...reference,...hats,hit(7,42,70,.5),hit(7,42,38,.64)];
    assert.ok(input.every(e=>has(generate(input,center)[1],e.note,time(e))));
    for (const phrase of patternsAt(input,.9,.05)) {
      for (const t of [0,4,8,12]) assert.ok(has(phrase,51,t) && !has(phrase,42,t));
      if(spacing===2) for(const t of [2,6,10,14]) {
        assert.ok(has(phrase,51,t+2/3) && !has(phrase,42,t));
      }
      for(const authored of input.slice(-2)) {
        assert.ok(phrase.some(e=>e.note===42 && time(e)===time(authored) && e.velocity===authored.velocity));
      }
    }
    const ride=hats.map(e=>({...e,note:51}));
    for(const phrase of patternsAt([...reference,...ride],.9,.95)) {
      for(const e of ride) assert.ok(has(phrase,42,time(e)) && !has(phrase,51,time(e)));
    }
  }
});

test('generated strokes respect two hands, one clock surface, deliberate kit voices and nearby explicit pickups', () => {
  const input=[hit(0,36),hit(4,38,109),hit(4,42,80),hit(8,36),hit(11,50,73,.5),hit(15,45,66,.5)];
  for (const x of densities) for(const y of [.05,.47,.95]) for(const phrase of patternsAt(input,x,y)) {
    for (const e of input) assert.ok(has(phrase,e.note,time(e)));
    for (const key of [45,50]) assert.equal(lane(phrase,key).length,1);
    for(const e of phrase) {
      const hands=new Set(phrase.filter(a=>a.note!==36 && Math.abs(time(a)-time(e))<.15).map(a=>a.note));
      assert.ok(hands.size<=2);
      assert.ok([...hands].filter(n=>[42,46,51].includes(n)).length<=1);
    }
  }
  const pickups=[hit(0,36),hit(4,38,103,.08),hit(8,36)];
  for(const phrase of patternsAt(pickups,.9,.95)) assert.equal(lane(phrase,38).filter(e=>Math.abs(time(e)-4)<.26).length,1);
});
