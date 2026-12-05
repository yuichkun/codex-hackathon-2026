// Offline replay. Run with --help for inputs, metrics and local MIDI output.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const app = path.resolve(__dirname, '..');
const voices = { kick: 36, snare: 38, hat: 42 };
const sets = ['saved', 'baseline', 'candidate'];
const usage = `node tools/replay-calibration.cjs --reference ID [--reference ID ...]
  (--baseline FILE | --baseline-rev REV) [--candidate FILE] [--control-pad DENSITY,TENSION]
  [--midi-dir NEW_DIRECTORY] < trials.json

Input is a calibration export or trial array. A sliced row may contain a string
reference ID and its expected event array. Only selected reference IDs are scored.
JSON reports each of three variants and pooled counts by voice. A hit matches one
target hit at the same nominal sixteenth step and voice. Timing and velocity are
also compared for exact replay. MIDI listening files retain velocities and place
performed onsets on a high-resolution tick grid at the reference tempo.
--control-pad adds baseline and candidate scores for one shared density and tension
(both 0..1), alongside the recorded scores. MIDI always uses the recorded pad.
F1 is 1 when both parts are silent. A new MIDI directory must be outside Git.`;

class InputError extends Error {}
function check(condition, message) { if (!condition) throw new InputError(message); }

function options(argv) {
  const config = { reference: new Set() };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    check(['--reference', '--baseline', '--baseline-rev', '--candidate', '--midi-dir', '--control-pad'].includes(flag), 'Unknown replay option.');
    const value = argv[i+1];
    check(value && !value.startsWith('--'), 'Missing option value.');
    if (flag === '--reference') config.reference.add(value);
    else {
      check(!config[flag.slice(2)], 'Repeated replay option.');
      config[flag.slice(2)] = value;
    }
  }
  check(config.reference.size, 'At least one explicit --reference is required.');
  check(Boolean(config.baseline) !== Boolean(config['baseline-rev']), 'Choose one baseline file or Git revision.');
  if (config['control-pad']) {
    const parts = config['control-pad'].split(',').map(value => value.trim());
    const values = parts.map(Number);
    check(parts.length === 2 && parts.every(Boolean)
      && values.every(value => Number.isFinite(value) && value >= 0 && value <= 1),
    'Expected --control-pad DENSITY,TENSION with both numbers between 0 and 1.');
    config.controlPad = { density: values[0], tension: values[1] };
  }
  return config;
}

function sourceAt(revision) {
  try {
    const git = args => execFileSync('git', args, { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = git(['rev-parse', '--verify', '--end-of-options', revision + '^{commit}']);
    return git(['cat-file', 'blob', commit + ':prototypes/beat-entry/rhythm.js']);
  } catch { throw new InputError('Baseline Git revision or generator not found.'); }
}

function engine(source) {
  const context = { window: {} };
  vm.runInNewContext(source, context);
  const rhythm = context.window.beatRhythm;
  check(typeof rhythm?.infer === 'function' && typeof rhythm.generate === 'function', 'Invalid generator module.');
  return rhythm;
}

function selectTrials(input, ids) {
  const all = Array.isArray(input) ? input : input?.trials;
  check(Array.isArray(all), 'Expected a calibration export or trial array.');
  // Gate before inspecting marks, event arrays, settings or any other trial detail.
  const selected = [];
  for (const trial of all) {
    const ref = trial?.reference;
    const id = typeof ref === 'string' ? ref : ref?.id;
    if (!ids.has(id)) continue;
    selected.push(typeof ref === 'string' ? {
      ...trial, reference: { id, events: trial.expected, bpm: trial.bpm, ppq: trial.ppq }
    } : trial);
  }
  check(new Set(selected.map(trial => trial.reference.id)).size === ids.size, 'One or more selected references are absent.');
  return selected;
}

function checkedEvents(events) {
  check(Array.isArray(events) && events.every(e => e && Object.values(voices).includes(e.note)
    && Number.isInteger(e.step) && e.step >= 0 && e.step < 16
    && Number.isInteger(e.velocity) && e.velocity > 0 && e.velocity < 128
    && Number.isFinite(e.offset ?? 0) && e.step + (e.offset ?? 0) >= 0 && e.step + (e.offset ?? 0) < 16), 'Invalid selected drum events.');
  return events;
}

function variants(patterns) {
  check(Array.isArray(patterns) && patterns.length === 3, 'Expected three candidates for each selected trial.');
  return patterns.map(checkedEvents);
}

function replay(rhythm, marks, direction) {
  const roles = rhythm.infer(marks);
  return variants(rhythm.generate(marks, direction, roles));
}

// Ignore array order between simultaneous drum hits; retain every flam, velocity and offset.
function samePerformance(a, b) {
  const signature = events => events.map(e => [e.step, e.note, e.velocity, e.offset ?? 0].join('/')).sort().join(';');
  return signature(a) === signature(b);
}

function histogram(events, voice) {
  const bins = Array(16).fill(0);
  for (const e of events) if (e.note === voice) bins[e.step]++;
  return bins;
}
function counts(matches = 0, extras = 0, misses = 0) {
  const denom = 2 * matches + extras + misses;
  return { target: matches + misses, predicted: matches + extras, matches, extras, misses, f1: denom ? 2*matches/denom : 1 };
}
function pool(rows) {
  return counts(rows.reduce((n,r) => n+r.matches, 0), rows.reduce((n,r) => n+r.extras, 0), rows.reduce((n,r) => n+r.misses, 0));
}
function score(target, output) {
  const byVoice = {};
  for (const [name, voice] of Object.entries(voices)) {
    const ref = histogram(target, voice), pred = histogram(output, voice);
    const hits = ref.reduce((n,x,i) => n + Math.min(x, pred[i]), 0);
    byVoice[name] = counts(hits, pred.reduce((a,b) => a+b, 0) - hits, ref.reduce((a,b) => a+b, 0) - hits);
  }
  return { total: pool(Object.values(byVoice)), byVoice };
}
function pooledScores(rows) {
  return { total: pool(rows.map(row => row.total)),
    byVoice: Object.fromEntries(Object.keys(voices).map(v => [v, pool(rows.map(row => row.byVoice[v]))])) };
}

function variable(n) {
  const bytes = [n % 128];
  for (n = Math.floor(n / 128); n; n = Math.floor(n / 128)) bytes.unshift(128 | n % 128);
  return bytes;
}
function midi(events, bpm, ppq) {
  const tempo = Math.round(60000000 / bpm);
  check(Number.isInteger(tempo) && tempo >= 1 && tempo <= 0xffffff, 'Unsupported MIDI tempo.');
  const messages = [];
  const bar = ppq * 4;
  for (const e of events) {
    const tick = Math.min(bar-1, Math.round((e.step + (e.offset ?? 0)) * ppq / 4));
    messages.push([tick, 0x99, e.note, e.velocity], [Math.min(bar, tick + Math.max(1, Math.round(ppq/16))), 0x89, e.note, 0]);
  }
  messages.sort((a,b) => a[0]-b[0] || a[1]-b[1] || a[2]-b[2]);
  const track = [0, 0xff, 0x51, 3, tempo >> 16, tempo >> 8 & 255, tempo & 255, 0, 0xff, 0x58, 4, 4, 2, 24, 8];
  let previous = 0;
  for (const [tick, ...data] of messages) {
    track.push(...variable(tick-previous), ...data);
    previous = tick;
  }
  track.push(...variable(bar-previous), 0xff, 0x2f, 0);
  const header = Buffer.alloc(22);
  header.write('MThd'); header.writeUInt32BE(6,4); header.writeUInt16BE(1,10); header.writeUInt16BE(ppq,12);
  header.write('MTrk',14); header.writeUInt32BE(track.length,18);
  return Buffer.concat([header, Buffer.from(track)]);
}

function renderFiles(files, prefix, trial, generated) {
  const ppq = trial.reference.ppq ?? 960;
  check(Number.isInteger(ppq) && ppq > 0 && ppq <= 32767, 'Unsupported reference timing resolution.');
  const bpm = trial.reference.bpm ?? trial.settings?.bpm ?? 120;
  // A high multiple also represents candidate microtiming finer than the reference PPQ.
  const outputPpq = ppq * Math.max(1, Math.floor(30720 / ppq));
  files.set(prefix + '-reference.mid', midi(trial.reference.events, bpm, outputPpq));
  for (const [name, patterns] of Object.entries(generated)) {
    patterns.forEach((events, i) => files.set(prefix + '-' + name + '-' + (i+1) + '.mid', midi(events, bpm, outputPpq)));
  }
}
function writeListeningFiles(destination, files) {
  const dir = path.resolve(destination);
  const parent = fs.realpathSync(path.dirname(dir));
  const target = path.join(parent, path.basename(dir));
  check(!fs.existsSync(target), 'MIDI output must be a new directory.');
  for (let here = parent; ; here = path.dirname(here)) {
    const dotGit = path.join(here, '.git');
    const gitFile = fs.statSync(dotGit, { throwIfNoEntry: false })?.isFile();
    check(!gitFile && !fs.existsSync(path.join(dotGit,'HEAD')), 'Choose a MIDI directory outside every Git workspace.');
    if (path.dirname(here) === here) break;
  }
  let insideGit = false;
  try {
    execFileSync('git', ['rev-parse','--git-dir'], { cwd: parent, stdio: 'ignore' });
    insideGit = true;
  } catch (error) {
    // Git exits 128 for an ordinary directory outside a repository.
    if (error.status !== 128) throw error;
  }
  check(!insideGit, 'Choose a MIDI directory outside every Git workspace.');
  fs.mkdirSync(target, { mode: 0o700 });
  try {
    for (const [name, data] of files) fs.writeFileSync(path.join(target,name), data, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    for (const name of files.keys()) fs.rmSync(path.join(target,name), { force: true });
    fs.rmdirSync(target);
    throw error;
  }
}

function poolTrials(reports, names) {
  return Object.fromEntries(names.map(name => [
    name, [0, 1, 2].map(i => pooledScores(reports.map(report => report.scores[name][i])))
  ]));
}

function measureControl(selected, engines, direction) {
  const trials = selected.map((trial, index) => {
    const scores = {};
    for (const [name, rhythm] of Object.entries(engines)) {
      const patterns = replay(rhythm, trial.marks, direction);
      scores[name] = patterns.map(events => score(trial.reference.events, events));
    }
    return { trial: index + 1, reference: trial.reference.id, scores };
  });
  return { direction, trials, pooled: poolTrials(trials, Object.keys(engines)) };
}

function measure(selected, engines, files) {
  const reports = selected.map((trial,i) => {
    checkedEvents(trial.reference.events);
    check(!trial.settings?.performancePatternIds?.length, 'Replay requires the selected trial’s external performance corpus.');
    check(Array.isArray(trial.marks) && trial.marks.length && trial.marks.every(m => ['red','blue','yellow'].includes(m?.color)
      && [m.x,m.y].every(v => Number.isFinite(v) && v >= 0 && v <= 1)), 'Invalid selected sketch.');
    check([trial.direction?.density, trial.direction?.tension].every(v => Number.isFinite(v) && v >= 0 && v <= 1), 'Invalid selected direction.');
    const generated = { saved: variants(trial.candidates) }, invariance = {};
    const colors = { red: 'blue', blue: 'yellow', yellow: 'red' };
    for (const [name, rhythm] of Object.entries(engines)) {
      const normal = replay(rhythm, trial.marks, trial.direction);
      generated[name] = normal;
      const recolored = replay(rhythm, trial.marks.map(m => ({ ...m, color: colors[m.color] })), trial.direction);
      const moved = replay(rhythm, trial.marks.map(m => ({ ...m, x: .1+.65*m.x, y: .2+.55*m.y })), trial.direction);
      invariance[name] = { recolor: normal.map((p,j) => samePerformance(p,recolored[j])),
        translateScale: normal.map((p,j) => samePerformance(p,moved[j])) };
    }
    const scores = Object.fromEntries(sets.map(name => [name, generated[name].map(out => score(trial.reference.events,out))]));
    if (files) renderFiles(files, 't' + String(i+1).padStart(2,'0'), trial, generated);
    return { trial:i+1, reference:trial.reference.id, scores, invariance,
      baselineMatchesSaved: generated.saved.map((p,j) => samePerformance(p,generated.baseline[j])) };
  });
  return { trialCount: reports.length, trials: reports, pooled: poolTrials(reports, sets) };
}

function main(args) {
  if (args.length === 1 && args[0] === '--help') return process.stdout.write(usage + '\n');
  const cfg = options(args);
  let input;
  try { input = JSON.parse(fs.readFileSync(0,'utf8')); } catch { throw new InputError('Could not parse calibration JSON on stdin.'); }
  const selected = selectTrials(input, cfg.reference);
  const baseline = cfg.baseline ? fs.readFileSync(cfg.baseline,'utf8') : sourceAt(cfg['baseline-rev']);
  const candidate = fs.readFileSync(cfg.candidate || path.join(app,'rhythm.js'),'utf8');
  const files = cfg['midi-dir'] ? new Map() : null;
  const engines = { baseline: engine(baseline), candidate: engine(candidate) };
  const report = measure(selected, engines, files);
  if (cfg.controlPad) report.controlPad = measureControl(selected, engines, cfg.controlPad);
  if (files) writeListeningFiles(cfg['midi-dir'],files);
  process.stdout.write(JSON.stringify(report) + '\n');
}
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(error instanceof InputError ? error.message : 'Replay failed. Check the generator and output directory.');
    process.exitCode = 1;
  }
}
module.exports = { selectTrials, score, samePerformance, midi };
