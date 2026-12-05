const {test} = require('node:test');
const assert = require('node:assert/strict');
const {generator,input,direction,rhythms,touches,metrics} = require('../tools/compare-performed-retrieval.cjs');
const at = e => e.step+(e.offset ?? 0);
const hit = (step,note,velocity=96,offset=0) => ({step,note,velocity,offset});
const plain = value => JSON.parse(JSON.stringify(value));

test('all 16 plans rank and audition three opaque IDs from imported MIDI without altering the original center', () => {
  const env = generator();
  const sequence = env.beatSequence;
  const library = env.beatPerformances.getPatterns();
  const selected = new Set();
  for (const rhythm of rhythms) for (const touch of touches) {
    const plan = {rhythm,touch};
    const options = sequence.shortlist(input,direction,plan);
    assert.equal(options.length,3);
    assert.equal(new Set(options.map(o=>o.id)).size,3);
    selected.add(options[0].id);
    for (const choice of options) {
      assert.match(choice.id,/^take-\d+$/);
      assert.ok(Number.isFinite(choice.fit) && Number.isFinite(choice.score));
      const preview = sequence.audition(input,direction,plan,choice.id);
      const source = library[Number(choice.id.slice(5))-1];
      assert.ok(preview.length>=3);
      assert.ok(preview.every(e=>source.events.some(s=>s.note===e.note && at(e)===at(s) && e.velocity===s.velocity)));
    }
    const rolls = sequence.generate(input,direction,plan);
    assert.deepEqual(plain(rolls[0]),plain(sequence.audition(input,direction,plan,options[0].id)));
    assert.deepEqual(plain(rolls[1]),input);
    const sums = metrics(rolls,library);
    assert.equal(sums.original,sums.hits);
    assert.equal(sums.anchors,6);
    assert.equal(sums.closeCopies+sums.rest+sums.overHands,0);
    assert.equal(sequence.audition(input,direction,plan,'unknown'),null);
  }
  assert.ok(selected.size>=8, 'style and touch select substantially different performed bars');
});

test('original center preserves every authored 32nd, velocity and optional field at arbitrary pad positions', () => {
  const explicit = [hit(0,36),hit(4,38,111,.12),hit(4,38,73,.5),{step:8,note:36}];
  for (const env of [generator(),generator(false,[])]) for (const density of [0,.5,1]) for (const tension of [0,.5,1]) {
    const output=env.beatSequence.generate(explicit,{density,tension},{rhythm:'broken',touch:'drive'});
    assert.deepEqual(plain(output[1]),explicit);
  }
});

test('reserves near source hits once, keeps authored stacks intact, and respects a vacant quarter', () => {
  const env = generator(false,[]);
  const original = [hit(0,36),hit(4,38,111),hit(4,51,99),hit(8,36)];
  const performance = [hit(0,36,92,.06),hit(4,38,108,.08),hit(4,51,77),hit(4,42,61,.06),
    hit(8,36,94,.03),hit(10,42,88,.08),hit(10,42,45,.22),hit(12,38,99)];
  env.beatPerformances.loadPatterns([
    {kind:'beat',id:'one',events:performance},{kind:'beat',id:'renamed',events:performance},
    {kind:'fill',id:'fill',events:[hit(12,50)]}]);
  const options=env.beatSequence.shortlist(original,direction);
  assert.equal(options.length,1);
  const [left,center,right]=env.beatSequence.generate(original,direction);
  assert.deepEqual(plain(center),original);
  for (const roll of [left,right]) {
    assert.equal(roll.filter(e=>e.note===36).length,2);
    assert.ok(roll.some(e=>e.note===38 && at(e)===4 && e.velocity===111));
    assert.ok(!roll.some(e=>e.note===42 && e.step===4));
    assert.ok(!roll.some(e=>at(e)>=12));
    assert.deepEqual(plain(roll.filter(e=>e.note===42)),performance.slice(5,7));
  }
});

test('ranks matching by rounded 32nds while keeping real offsets and velocities on audition', () => {
  const env = generator(false,[]);
  const skeleton = [hit(1,36),hit(2,42),hit(4,38),hit(6,42),hit(8,36),hit(10,42),hit(12,38),hit(14,42)];
  const near = skeleton.map(e=>({...e,offset:.04,velocity:65}));
  const loose = skeleton.map(e=>({...e,offset:-.22,velocity:95}));
  const moved32nd = near.map((e,i)=>i===3 ? {...e,step:e.step+1,offset:-.5} : e);
  env.beatPerformances.loadPatterns([near,loose,moved32nd].map((events,i)=>({kind:'beat',id:'src-'+i,events})));
  const choices = env.beatSequence.shortlist(skeleton,direction,{rhythm:'pocket',touch:'natural'});
  const of = id => choices.find(c=>c.id===id);
  assert.equal(of('take-1').fit,of('take-2').fit);
  assert.ok(of('take-3').fit < of('take-1').fit);
  for (const [id,source] of [['take-1',near],['take-2',loose]]) {
    const output=env.beatSequence.audition(skeleton,direction,{rhythm:'pocket',touch:'natural'},id);
    assert.deepEqual(plain(output),source);
  }
});

test('audition MIDIs preserve selected note onsets and velocities at the documented PPQ', () => {
  const {midi} = require('../tools/compare-performed-retrieval.cjs');
  const env=generator();
  const plan={rhythm:'swing',touch:'brush'};
  const choices=env.beatSequence.shortlist(input,direction,plan);
  const rolls=[env.beatSequence.generate(input,direction,plan)[1],
    ...choices.map(c=>env.beatSequence.audition(input,direction,plan,c.id))];
  for (const roll of rolls) {
    const bytes=midi(roll.map(e=>[at(e),e.note,e.velocity]),9600);
    assert.equal(bytes.readUInt16BE(12),9600);
    const [bar]=env.beatPerformances.parseMidi(bytes,{name:'roundtrip',kind:'beat'});
    assert.equal(bar.events.length,roll.length);
    assert.ok(roll.every(e=>bar.events.some(s=>e.note===s.note && Math.abs(at(e)-at(s))<=1/4800 && e.velocity===s.velocity)));
  }
});
