// All bars are deliberately composed test fixtures encoded as Standard MIDI.
// Run from any directory: node tools/compare-performed-retrieval.cjs
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const baseCommit = '8a6c014';
const rhythms = ['space','pocket','swing','broken'];
const touches = ['brush','natural','drive','doubleKick'];
const input = [ [0,36], [4,38], [8,36] ].map(([step,note]) => ({step,note,offset:0,velocity:96}));
const direction = {density:.5,tension:.5};
const at = e => e.step+(e.offset ?? 0);

function midi(strokes, ppq = 480) {
  // One 4/4 bar at the MIDI default 120 BPM. End a note before a retrigger
  // on the same lane; exported files can be auditioned in a DAW or GM player.
  const sorted = strokes.map(([pos,note,velocity]) => ({tick:Math.round(pos*ppq/4),note,velocity}))
    .sort((a,b) => a.tick-b.tick || a.note-b.note);
  const messages = [];
  const barEnd = 4*ppq;
  for (const [i,hit] of sorted.entries()) {
    const next = sorted.slice(i+1).find(e => e.note===hit.note && e.tick>hit.tick);
    const off = Math.min(hit.tick+Math.max(1,Math.round(ppq/32)),next?.tick ?? barEnd,barEnd);
    messages.push([hit.tick,0x99,hit.note,hit.velocity],[off,0x89,hit.note,0]);
  }
  messages.sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  messages.push([barEnd,255,47,0]);
  const track = [];
  let prev = 0;
  for (const [tick,status,note,value] of messages) {
    let delta=tick-prev;
    const length=[delta & 127];
    while ((delta=Math.floor(delta/128))>0) length.unshift((delta & 127)|128);
    track.push(...length,status,note,value);
    prev=tick;
  }
  const header = Buffer.from([77,84,104,100,0,0,0,6,0,0,0,1,ppq>>>8,ppq&255,77,84,114,107]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(track.length);
  return Buffer.concat([header,size,Buffer.from(track)]);
}

function sources() {
  const phrases = {
    space: [[4.09,42]],
    pocket: [[.08,42],[2.03,42],[4.09,42],[6.02,42],[8.09,42],[10.02,42]],
    swing: [[.08,51],[2+2/3,51],[4.09,51],[6+2/3,51],[8.09,51],[10+2/3,51]],
    broken: [[1.1,38],[3.2,42],[5.3,39],[7.08,38],[9.2,39],[10.1,42]]
  };
  const levels = {brush:53,natural:86,drive:114,doubleKick:101};
  return rhythms.flatMap(rhythm => touches.map(touch => {
    const v = levels[touch];
    const strokes = [[.06,36,v+4],[4.08,38,v+7],[8.03,36,v+2]];
    for (const [i,[pos,note]] of phrases[rhythm].entries()) strokes.push([pos,note,v-12+3*(i%3)]);
    if (touch==='doubleKick') strokes.push([8.58,36,58],[9.08,36,64]);
    return {id:rhythm+'-'+touch,bytes:midi(strokes)};
  }));
}

function generator(baseline = false, files = sources()) {
  const env = vm.createContext({window:{},TextDecoder});
  for (const name of ['kit.js','performances.js','sequence-generator.js']) {
    const historical = baseline && name==='sequence-generator.js';
    const script = historical ? execFileSync('git',['show',baseCommit+':prototypes/beat-entry/'+name],{cwd:root})
      : fs.readFileSync(path.join(root,name));
    vm.runInContext(String(script),env,{filename:name});
  }
  for (const source of files) env.window.beatPerformances.importMidi(source.bytes,{kind:'beat',name:source.id+'.mid'});
  return env.window;
}

function metrics(outputs, library) {
  const outer = [outputs[0],outputs[2]];
  let hits = 0, original = 0, anchors = 0, rest = 0, closeCopies = 0, overHands = 0;
  const sources = [];
  for (const notes of outer) {
    hits += notes.length;
    const matches = library.map(source => {
      const available = source.events.slice();
      let n=0;
      for (const event of notes) {
        const match = available.findIndex(s => s.note===event.note && Math.abs(at(s)-at(event))<1e-7 && s.velocity===event.velocity);
        if (match>=0) { available.splice(match,1); n++; }
      }
      return {id:source.id,n};
    }).sort((a,b) => b.n-a.n);
    original += matches[0].n;
    sources.push(matches[0].n > 0 && matches[0].n !== matches[1]?.n ? matches[0].id.replace(/^midi:/,'').replace(/\.mid#0$/,'') : null);
    anchors += input.filter(a => notes.some(e => e.note===a.note && Math.abs(at(e)-at(a))<=.28)).length;
    rest += notes.filter(e => at(e)>=12).length;
    closeCopies += input.reduce((sum,a) => sum+Math.max(0,notes.filter(e => e.note===a.note && Math.abs(at(e)-at(a))<=.16).length-1),0);
    overHands += notes.filter(e => e.note!==36 && new Set(notes.filter(n => n.note!==36 && Math.abs(at(e)-at(n))<.15).map(n => n.note)).size>2).length;
  }
  const centerExact = outputs[1].length===input.length && input.every(a => outputs[1].some(e => e.note===a.note && at(e)===at(a) && e.velocity===a.velocity));
  return {hits,original,anchors,rest,closeCopies,overHands,centerExact,sources};
}

if (require.main===module) {
  // With explicit local paths, use anonymous IDs in all metrics. Input files
  // are read only; no audio/MIDI/source names are written or transferred.
  const paths = process.argv.slice(2);
  const flag = paths.indexOf('--audition-dir');
  let directory;
  if (flag>=0) {
    const requested = paths[flag+1];
    if (!requested) throw Error('Specify a new outside-worktree directory for MIDI auditions.');
    const parent = fs.realpathSync(path.dirname(path.resolve(requested)));
    directory=path.join(parent,path.basename(requested));
    const checkout = fs.realpathSync(path.resolve(root,'../..'));
    const rel=path.relative(checkout,directory);
    if (rel!=='..' && !rel.startsWith('..'+path.sep)) throw Error('Write auditions outside the worktree.');
    paths.splice(flag,2);
  }
  const files = paths.length ? paths.map((file,i) => ({id:'source-'+(i+1),bytes:fs.readFileSync(file)})) : sources();
  const engines = {baseline:generator(true,files),experiment:generator(false,files)};
  if (directory) {
    const plan={rhythm:'swing',touch:'brush'};
    const {generate,shortlist,audition}=engines.experiment.beatSequence;
    const choices=shortlist(input,direction,plan);
    if (!choices.length) throw Error('No compatible performed bars to audition.');
    const rolls = [
      ['original',generate(input,direction,plan)[1]],
      ['baseline-left',engines.baseline.beatSequence.generate(input,direction,plan)[0]],
      ...choices.map((choice,i) => ['rank-'+(i+1),audition(input,direction,plan,choice.id)])
    ];
    fs.mkdirSync(directory,{mode:0o700});
    for (const [name,roll] of rolls) {
      const bytes=midi(roll.map(e=>[at(e),e.note,e.velocity ?? 96]),9600);
      fs.writeFileSync(path.join(directory,name+'.mid'),bytes,{flag:'wx',mode:0o600});
    }
    console.log('Wrote '+rolls.length+' private 9600-PPQ audition MIDIs for swing/brush.');
  }
  for (const [name,env] of Object.entries(engines)) {
    const library = env.beatPerformances.getPatterns();
    const sums = {hits:0,original:0,anchors:0,rest:0,closeCopies:0,overHands:0,centerExact:0};
    const pairs = new Set();
    for (const rhythm of rhythms) for (const touch of touches) {
      const plan = {rhythm,touch};
      const result = metrics(env.beatSequence.generate(input,direction,plan),library);
      for (const key of Object.keys(sums)) sums[key] += Number(result[key]);
      if (result.sources.every(Boolean)) pairs.add(result.sources.join('/'));
      if (rhythm==='swing' && touch==='brush') {
        console.log(name,'swing/brush',JSON.stringify(result));
        if (env.beatSequence.shortlist) {
          const ranked = env.beatSequence.shortlist(input,direction,plan);
          console.log('ranked',JSON.stringify(ranked.map(candidate => {
            const preview = env.beatSequence.audition(input,direction,plan,candidate.id);
            return {...candidate,previewHits:preview.length};
          })));
        }
      }
    }
    console.log(name,'16 plans',JSON.stringify({...sums,uniquelyAttributedSourcePairs:pairs.size}));
  }
}

module.exports = {generator, sources, input, direction, rhythms, touches, metrics, midi};
