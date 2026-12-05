const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const cli = path.resolve(__dirname, '../tools/replay-calibration.cjs');
const { selectTrials, score, samePerformance, midi } = require(cli);

const hit = (step, note, velocity = 90, offset = 0) => ({ step, note, velocity, offset });
const target = [hit(2,38,71,-0.25), hit(2,38,101,0.125), hit(5,42,30)];
const take = [hit(2,38,71,-0.25), hit(5,42,30), hit(7,36,89)];
const trial = { reference:{ id:'test-only', bpm:120, ppq:96, events:target },
  marks:[{ color:'yellow', x:0.21, y:0.57 }], direction:{ density:0.26, tension:0.3 }, candidates:[take,take,take] };

test('selection checks only reference IDs and requires the entire declared selection', () => {
  const excluded = { reference:{id:'unselected-synthetic'}, get marks() { throw new Error('read excluded marks'); } };
  const included = new Set(['test-only']);
  assert.deepEqual(selectTrials({ trials:[excluded,trial] },included), [trial]);
  assert.deepEqual(selectTrials([trial,excluded],included), [trial]);
  assert.throws(() => selectTrials([trial],new Set(['absent-synthetic'])), /absent/);
});

test('one-to-one nominal onset metrics retain same-cell flams and distinguish exact playback', () => {
  const { total, byVoice } = score(target,take);
  assert.deepEqual(total,{ target:3, predicted:3, matches:2, extras:1, misses:1, f1:2/3 });
  assert.deepEqual(byVoice.snare,{ target:2, predicted:1, matches:1, extras:0, misses:1, f1:2/3 });
  assert.equal(byVoice.kick.f1,0);
  assert.equal(score([],[]).total.f1,1);
  assert.ok(samePerformance(take,take.slice().reverse()));
  assert.ok(!samePerformance(take,[{...take[0], offset:0},...take.slice(1)]));
});

test('MIDI serializes performed sixteenth positions, velocity and complete bar', () => {
  const bytes = midi(target,120,96);
  assert.equal(bytes.toString('ascii',0,4),'MThd');
  assert.equal(bytes.readUInt16BE(12),96);
  assert.equal(bytes.readUInt32BE(18),bytes.length-22);
  assert.deepEqual([...bytes.subarray(22,29)],[0,255,81,3,7,161,32]); // 500000 microseconds/quarter
  let cursor=22, tick=0;
  const notes=[];
  function vlq() {
    let n=0, byte;
    do { byte=bytes[cursor++]; n=n*128+(byte&127); } while (byte&128);
    return n;
  }
  while (cursor < bytes.length) {
    tick+=vlq();
    const status=bytes[cursor++];
    if (status===0xff) {
      cursor++;
      const length=vlq();
      cursor+=length;
    } else {
      const note=bytes[cursor++], velocity=bytes[cursor++];
      if (status===0x99) notes.push([tick,note,velocity]);
    }
  }
  assert.deepEqual(notes,[[42,38,71],[51,38,101],[120,42,30]]);
  assert.equal(tick,384);
});

test('CLI replays synthetic selected cases, exports private files only when asked and never prints inputs', t => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'beat-replay-test-'));
  t.after(() => fs.rmSync(temp,{recursive:true,force:true}));
  const model=path.join(temp,'generator.js');
  const source='window.beatRhythm={infer(){return {}},generate(){return '+JSON.stringify([take,take,take])+'}}';
  fs.writeFileSync(model,source);
  const args=['--reference','test-only','--baseline',model,'--candidate',model];
  const exported={trials:[{reference:{id:'unselected-synthetic'},marks:'private-sentinel'},trial]};
  const run=(flags,input=JSON.stringify(exported),env=process.env) => spawnSync(process.execPath,[cli,...flags],{input,env,encoding:'utf8'});
  const a=run(args), b=run(args);
  const sliced={ ...trial, reference:trial.reference.id, expected:trial.reference.events };
  const sliceReport=run(args,JSON.stringify([sliced]));
  assert.equal(sliceReport.status,0,sliceReport.stderr);
  assert.equal(sliceReport.stdout,a.stdout);
  assert.equal(a.status,0,a.stderr);
  assert.equal(a.stdout,b.stdout);
  assert.equal(a.stderr,'');
  assert.doesNotMatch(a.stdout,/private-sentinel|unselected-synthetic|velocity|0\.21|\.mid/);
  assert.deepEqual(fs.readdirSync(temp),['generator.js']);
  const report=JSON.parse(a.stdout);
  assert.equal(report.trialCount,1);
  assert.deepEqual(report.trials[0].baselineMatchesSaved,[true,true,true]);
  assert.deepEqual(report.trials[0].invariance.candidate.translateScale,[true,true,true]);
  assert.equal(report.pooled.saved[0].total.f1,2/3);
  const directory=path.join(temp,'render');
  const listen=run([...args,'--midi-dir',directory]);
  assert.equal(listen.status,0,listen.stderr);
  assert.equal(fs.readdirSync(directory).length,10);
  assert.equal(fs.readFileSync(path.join(directory,'t01-reference.mid')).toString('ascii',0,4),'MThd');
  assert.equal(fs.statSync(path.join(directory,'t01-saved-3.mid')).mode & 0o777,0o600);
  assert.match(run([...args,'--midi-dir',directory]).stderr,/new directory/);
  assert.match(run(['--baseline',model],'{').stderr,/--reference/);
  assert.match(run(args,'{').stderr,/parse/);
  const withCorpus=JSON.stringify([{...trial,settings:{performancePatternIds:['withheld-token']}}]);
  const noCorpus=run(args,withCorpus);
  assert.notEqual(noCorpus.status,0);assert.equal(noCorpus.stdout,'');
  assert.match(noCorpus.stderr,/corpus/);assert.doesNotMatch(noCorpus.stderr,/withheld-token/);

  // A temporary history made only from this synthetic generator exercises the revision path.
  const git=(...cmd) => {
    const r=spawnSync('git',cmd,{cwd:temp,encoding:'utf8'});
    assert.equal(r.status,0,r.stderr);
  };
  git('init','-q');
  const tracked=path.join(temp,'prototypes/beat-entry');
  fs.mkdirSync(tracked,{recursive:true});fs.copyFileSync(model,path.join(tracked,'rhythm.js'));
  git('add','prototypes');git('-c','user.name=Test','-c','user.email=test@invalid','commit','-qm','fixture');
  const env={...process.env,GIT_DIR:path.join(temp,'.git'),GIT_WORK_TREE:temp};
  const revision=run(['--reference','test-only','--baseline-rev','HEAD','--candidate',model],JSON.stringify(exported),env);
  assert.equal(revision.status,0,revision.stderr);assert.equal(revision.stdout,a.stdout);
  assert.match(run([...args,'--midi-dir',path.join(tracked,'private')]).stderr,/outside every Git/);
  assert.ok(!fs.existsSync(path.join(tracked,'private')));
});

test('a shared pad isolates two copies of the same sketch without replacing recorded scores or MIDI', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-pad-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const model = path.join(dir, 'synthetic.js');
  fs.writeFileSync(model, `window.beatRhythm = {
    infer() { return {}; },
    generate(marks, direction) {
      const step = direction.tension > 0.5 ? 7 : 3;
      const notes = [{ note: 36, step, velocity: 90 }];
      if (direction.density > 0.5) notes.push({ note: 42, step: 1, velocity: 70 });
      return [notes, notes, notes];
    }
  };`);
  const sparse = [hit(3,36,90)];
  const dense = [hit(7,36,90), hit(1,42,70)];
  const cases = [[0.1,sparse], [0.9,dense]].map(([value, notes]) => ({
    ...trial, reference: 'pad-test', expected: dense, direction: { density: value, tension: value },
    candidates: [notes, notes, notes]
  }));
  const args = [cli, '--reference', 'pad-test', '--baseline', model, '--candidate', model];
  const run = extra => spawnSync(process.execPath, [...args, ...extra], { input: JSON.stringify(cases), encoding:'utf8' });
  const recorded = JSON.parse(run([]).stdout);
  const midiDir = path.join(dir, 'listen');
  const measured = run(['--control-pad', '1,1', '--midi-dir', midiDir]);
  assert.equal(measured.status, 0, measured.stderr);
  const { controlPad, ...original } = JSON.parse(measured.stdout);
  assert.deepEqual(original, recorded);
  assert.deepEqual(recorded.trials.map(row => row.baselineMatchesSaved), [[true,true,true],[true,true,true]]);
  assert.deepEqual(controlPad.direction, { density:1, tension:1 });
  assert.deepEqual(Object.keys(controlPad.trials[0].scores), ['baseline','candidate']);
  for (const name of ['baseline','candidate']) {
    assert.notDeepEqual(recorded.trials[0].scores[name], recorded.trials[1].scores[name]);
    assert.deepEqual(controlPad.trials[0].scores[name], controlPad.trials[1].scores[name]);
    assert.deepEqual(controlPad.trials[0].scores[name], recorded.trials[1].scores[name]);
    assert.ok(controlPad.pooled[name].every(variant => variant.total.f1 === 1));
  }
  assert.equal(fs.readdirSync(midiDir).length, 20);
  assert.deepEqual(fs.readFileSync(path.join(midiDir,'t01-baseline-1.mid')), fs.readFileSync(path.join(midiDir,'t01-saved-1.mid')));
  for (const invalid of ['0.2', '0.2,', '0.2,1.1', 'NaN,0.1']) {
    const result = run(['--control-pad',invalid]);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/--control-pad/);
  }
});
