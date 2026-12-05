(() => {
  'use strict';

  const kit = window.beatKit.map(voice => voice.note);
  const coreRoles = [36, 38, 42];
  const cymbals = new Set([42, 46, 51]);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const unit = value => Number.isFinite(value) ? clamp(value, 0, 1) : 0.5;
  const cell = (step, note) => step * 128 + note;
  const sortNotes = notes => notes.sort((a, b) => a.step - b.step || a.note - b.note ||
    (a.offset ?? 0) - (b.offset ?? 0) || (b.velocity ?? 0) - (a.velocity ?? 0));

  // One-bar rhythmic phrases for ranking potential additions, one row per instrument.
  // The same motif can have a straight backbeat, an anticipating bass, or a late answer.
  const motifs = [
    [[0, 8, 10], [4, 12], [0, 4, 8, 12]],
    [[0, 6, 11, 14], [4, 12, 15], [2, 6, 10, 14]],
    [[0, 3, 8, 13], [4, 10, 12], [0, 2, 6, 8, 12, 14]],
    [[0, 7, 10], [8, 11, 15], [0, 4, 6, 10, 12, 14]],
    [[0, 4, 8, 12], [4, 12, 14], [2, 6, 10, 14, 15]],
    [[0, 5, 9, 14], [3, 7, 12], [0, 3, 6, 8, 11, 14]]
  ].map(rows => new Set(rows.flatMap((steps, lane) => steps.map(step => cell(step, coreRoles[lane])))));

  function grid(events) {
    const cells = new Map();
    for (const event of events) {
      if (!event || !kit.includes(event.note) || !Number.isInteger(event.step) || event.step < 0 || event.step > 15) continue;
      const id = cell(event.step, event.note);
      if (!cells.has(id)) cells.set(id, []);
      cells.get(id).push(event);
    }
    return cells;
  }

  // Match explicit instrument/onset pairs. Loose meter matches break ties between takes
  // that cover the same number of anchors. Do not let a busy hat part drown out the bass.
  function similarity(input, pattern) {
    let matches = 0, weight = 0, extra = 0;
    for (const id of input.keys()) {
      const importance = cymbals.has(id % 128) ? 0.6 : 1;
      weight += importance;
      if (pattern instanceof Map) {
        // Two taps half a sixteenth apart can occupy the same nominal cell. Compare
        // the neighbouring cells too, so equivalent encodings agree at the boundary.
        const potential = [-128,0,128].flatMap(delta => pattern.get(id+delta) || []);
        const hits = input.get(id);
        for (const e of hits) {
          const timing = potential.reduce((best, p) => Math.max(best, 1-2*Math.abs(position(e)-position(p))), 0);
          matches += importance * (0.25 * Number(pattern.has(id)) + 0.75 * timing) / hits.length;
        }
      } else if (pattern.has(id)) matches += importance;
    }
    for (const id of pattern.keys()) if (!input.has(id)) extra++;
    return matches / weight - 0.13 * extra / Math.max(1, pattern.size);
  }

  function ranked(input, choices) {
    return choices.map(pattern => ({ pattern, score: similarity(input, pattern) }))
      .sort((a, b) => b.score - a.score).map(entry => entry.pattern);
  }

  let lastLibrary, donorGrids = [], lastShape, nearest = [];
  function rankedTakes(input) {
    const library = window.beatPerformances?.getPatterns();
    if (library !== lastLibrary) {
      // The import API publishes immutable lists. Reindex only when the collection changes.
      lastLibrary = library;
      donorGrids = (library || []).filter(p => p.kind === 'beat').map(p => grid(p.events)).filter(cells => cells.size);
      lastShape = null;
    }
    if (!donorGrids.length) return [];
    const shape = [...input.values()].flat().map(e => e.note + '/' + position(e)).sort().join(',');
    if (shape !== lastShape) {
      nearest = ranked(input, donorGrids);
      lastShape = shape;
    }
    return nearest;
  }

  const rhythmStyles = new Map([['space', -0.32], ['pocket', -0.07], ['swing', 0.36], ['broken', 0.24]]);
  const touchStyles = new Map([['brush', -0.32], ['natural', 0], ['drive', 0.23], ['doubleKick', 0.36]]);
  const steer = (axis, bias) => clamp(axis + bias * (1 - 0.7 * Math.abs(2 * axis - 1)), 0, 1);
  const position = hit => hit.step + (hit.offset ?? 0);
  const sameTime = (a,b) => Math.abs(a-b) < 0.00001;

  function velocity(base, touch) {
    const v = touch < 0.5 ? base * (0.48 + 1.04 * touch) : base + (126 - base) * 1.65 * (touch - 0.5);
    return clamp(Math.round(v), 1, 127);
  }

  function salience(e) {
    const at = position(e);
    const on = steps => steps.some(s => Math.abs(at-s)<0.14);
    let pulse;
    if (e.note === 36) pulse = on([0]) ? 4 : on([8]) ? 3 : 0;
    else if (e.note === 38 || e.note === 39) pulse = on([4,12]) ? 4 : on([8]) ? 2 : 0;
    else if (e.note === 45 || e.note === 50) pulse = at >= 12 ? 2 : 0;
    else if (e.note === 46) pulse = on([2,6,10,14]) ? 3 : 0;
    else pulse = on([0,8]) ? 3 : on([4,12]) ? 2 : 0;
    return pulse + (e.velocity ?? 96)/127;
  }

  function shapeSource(events, x, touch, variant) {
    const chill = Math.max(0, 1-2*x);
    const swing = Math.max(0, 2*x-1);
    const retained = kit.flatMap(note => {
      const lane = events.filter(e => e.note === note);
      if (!chill || !lane.length) return lane;
      const minimum = lane.length >= 8 && (coreRoles.includes(note) || note === 51) ? 2 : 1;
      const count = Math.round(lane.length - (lane.length-minimum)*chill);
      return lane.sort((a,b) => salience(b)-salience(a) || position(a)-position(b)).slice(0,count);
    });
    return retained.map(hit => {
      const base = Number.isFinite(hit.velocity) ? clamp(hit.velocity,1,127) : 96;
      const accent = variant === 1 ? 0 : variant === 0 ? -3 : (hit.step >= 8 ? 5 : 2);
      const event = { ...hit, velocity: velocity(clamp(base + accent,1,127),touch) };
      // Keep recorded pickups and deliberate 32nds intact. The swung articulation
      // applies to straight eighth offbeats, including those entered by the user.
      if (swing && !(hit.offset ?? 0) && hit.step%4===2) {
        const delay = 2/3*swing;
        if (!occupied(retained,hit.step,hit.note,delay)) event.offset = delay;
      }
      if (touch !== 0.5) event.tone = touch;
      return event;
    });
  }

  // Never discard a second stroke in the same sixteenth. Physical onset also identifies
  // a pickup represented as step=7, offset=.5 or as step=8, offset=-.5.
  function occupied(output, step, note, offset = 0) {
    return output.some(e => e.note === note && sameTime(position(e), step + offset));
  }

  function hit(output, step, note, offset, strength, touch) {
    if (step + offset < 0 || step + offset >= 16 || occupied(output,step,note,offset)) return;
    if ((note === 42 || note === 46) && occupied(output,step,note === 42 ? 46 : 42,offset)) return;
    const event = { step, note, velocity: clamp(Math.round(strength),1,127), offset };
    if (touch !== 0.5) event.tone = touch;
    output.push(event);
  }

  // The timekeeper moves from closed hat to ride at the jazz end of the pad.
  // The offbeat of a swung eighth pair is at 2 + 2/3 sixteenths.
  const swingPhrases = [
    {36:[0, 10, 7], 38:[6, 11, 14], 42:[0, 4, 6, 8, 12, 14]},
    {36:[2, 8, 13], 38:[3, 10, 14], 42:[0, 4, 6, 8, 12, 14]},
    {36:[6, 11, 14], 38:[2, 7, 10, 15], 42:[0, 4, 6, 8, 12, 14, 2]}
  ];

  function additions(note, x, variant, existing) {
    if (note === 42) {
      const targets = [1, 0, 2][variant] + x * [5, 6, 6][variant];
      return Math.max(0, Math.round(targets) - existing);
    }
    const minimum = variant === 2 && note === 38 ? 1 : 0;
    return minimum + Math.round(x ** 1.4 * [3,3,5][variant]);
  }

  function optionsFor(role, note, x, motif, donor, input, phrase, broken) {
    const options = [];
    const jazz = Math.max(0, x * 2 - 1);
    for (let step=0; step<16; step++) {
      const id = cell(step,note), phase = step % 4;
      // At the right edge the drums trade displaced accents across the bar. At
      // the left, new downstrokes dominate, leaving the intervening space open.
      const plain = role === 42 ? (phase===0 ? 4 : phase===2 ? 2 : 0)
        : role === 36 ? (step===0 || step===8 ? 4 : phase===0 ? 1.7 : 0)
        : (step===4 || step===12 ? 4 : phase===0 ? 1.5 : 0);
      const comp = phrase[role].includes(step) ? 5 : 0;
      const answer = input.has(cell((step+8)%16,note)) ? 0.4 : 0;
      const fracture = broken && step%4===3 ? 1.8 : 0;
      const score = (1-jazz)*plain + jazz*comp + (motif.has(cell(step,role)) ? 1.1 : 0) +
        (donor?.has(id) ? 2.25 : 0) + fracture + answer;
      options.push({step,score});
    }
    return options.sort((a,b)=>b.score-a.score || a.step-b.step);
  }

  // Claps answer on backbeats, toms descend toward the barline, and the open hat
  // lifts an offbeat. Introduce these voices only if the user or matching take supplies one.
  const accents = new Map([
    [39,[4,12]], [50,[12,13,11]], [45,[14,15,10]], [46,[14,6,10,2]],
    [51,[0,8,4,12]], [42,[4,12]], [38,[4,12,15]]
  ]);

  function addKitAccents(output, authored, donor, backbone, x, touch, variant, amount, jazz) {
    const budget = Math.round((x < 0.3 ? 0 : (0.5 + x) * (variant === 2 ? 2 : 1)) * amount);
    if (!budget) return;
    const options = [];
    for (const [note, steps] of accents) {
      if (backbone.includes(note)) continue;
      const inPhrase = authored.has(note);
      const pairedTom = variant === 2 && x > 0.65 &&
        ((note === 45 && authored.has(50)) || (note === 50 && authored.has(45)));
      for (let step=0; step<16; step++) {
        const sample = donor?.get(cell(step,note));
        const rank = steps.indexOf(step);
        if (!inPhrase && !pairedTom && !(sample && variant === 2 && authored.size >= 2)) continue;
        if (rank < 0 && !sample) continue;
        const score = (sample ? 6 : 0) + (rank < 0 ? 0 : 3 - rank/2) + (inPhrase ? 1 : 0);
        options.push({ note, step, sample, score });
      }
    }
    options.sort((a,b) => b.score-a.score || a.step-b.step || a.note-b.note);
    const used = new Set();
    for (const { note, step, sample } of options) {
      if (used.size >= budget) break;
      if (used.has(note)) continue;
      const offset = cymbals.has(note) && step%4 === 2 ? jazz*2/3 : 0;
      const strokes = sample && touch >= .25 && touch <= .75 ? sample :
        [{ velocity: velocity(note === 39 ? 94 : cymbals.has(note) ? 74 : 83,touch), offset }];
      for (const stroke of strokes) {
        const timing = stroke.offset ?? 0;
        if (occupied(output,step,note,timing)) continue;
        const oppositeHat = note === 46 ? 42 : note === 42 ? 46 : null;
        if (oppositeHat && occupied(output,step,oppositeHat,timing)) continue;
        hit(output,step,note,timing,stroke.velocity,touch);
        used.add(note);
      }
    }
  }

  function arrange(output, input, motif, donor, x, touch, variant, amount, broken) {
    const jazz = Math.max(0, 2*x-1);
    const phrase = swingPhrases[variant];
    const authored = new Set([...input.keys()].map(id => id % 128));
    const backbeat = authored.has(39) && !authored.has(38) ? 39 : 38;
    const timekeeper = jazz > 0.5 || (authored.has(51) && !authored.has(42)) ? 51 : 42;
    const backbone = [36, backbeat, timekeeper];
    for (const [index, role] of coreRoles.entries()) {
      const note = backbone[index];
      const existing = new Set(output.filter(e=>e.note===note).map(e=>e.step)).size;
      const wanted = Math.round(additions(role,x,variant,existing) * amount);
      let added = 0;
      for (const {step} of optionsFor(role,note,x,motif,donor,input,phrase,broken)) {
        if (added >= wanted) break;
        const id = cell(step,note);
        const donated = donor?.get(id);
        // Exact copied dynamics and microtiming in compatible passages. Never
        // replace a played onset with a nearby recorded stroke.
        if (donated && jazz < 0.65 && touch >= 0.25 && touch <= 0.75) {
          const available = donated.filter(e => !occupied(output,e.step,note,e.offset||0));
          if (available.length) {
            for (const e of available) hit(output,e.step,note,e.offset||0,e.velocity,touch);
            added++;
            continue;
          }
        }
        const offset = step%4===2 ? jazz*2/3 : 0;
        // Do not double an explicit straight eighth with its swung interpretation.
        if (occupied(output,step,note,offset) || (offset && occupied(output,step,note))) continue;
        if (note === 42 && occupied(output,step,46,offset)) continue;
        const accent = role===42 ? (step%4===0 ? (step%8===4 ? 85 : 73) : 59)
          : role===38 ? (step%4===0 || phrase[38][0]===step ? 96 : 49) : (step%4===0 ? 98 : 81);
        hit(output,step,note,offset,velocity(accent,touch),touch);
        added++;
      }
    }

    addKitAccents(output,authored,donor,backbone,x,touch,variant,amount,jazz);
    if (jazz > 0.5) {
      // A skip before the ride downbeat and a soft snare answer remain distinct
      // from straight source hits, even when the nominal grid is completely full.
      const pickup = [6,14,10][variant];
      hit(output,pickup,timekeeper,2/3*jazz,velocity(63,touch),touch);
      hit(output,[7,11,15][variant],backbeat,1/3*jazz,29+15*touch,touch);
      hit(output,[10,6,14][variant],36,2/3*jazz,velocity(78,touch),touch);
    }
  }

  function kickRun(output, touch, variant, doubleKick) {
    if (touch < 0.72) return;
    // Repeated right/left kicks lead into a strong stroke. More aggressive
    // playing adds the second foot halfway between two sixteenths.
    const start = [5,9,13][variant];
    for (const step of [start,start+1]) hit(output,step,36,0,velocity(93,touch),touch);
    if (touch>=0.85 || doubleKick) {
      for (const step of [start,start+1]) hit(output,step,36,0.5,velocity(78,touch),touch);
    }
    const accent = output.filter(e=>e.note===38 && position(e)>0.35)
      .sort((a,b)=>b.velocity-a.velocity || position(b)-position(a))[0];
    if (accent) {
      const at = position(accent)-0.3;
      hit(output,Math.floor(at),38,at-Math.floor(at),34+10*touch,touch);
    }
  }

  function generate(events, direction = {}, plan = {}) {
    const input = grid(Array.isArray(events) ? events : []);
    if (!input.size) return [[], [], []];
    const x = unit(direction.density), y = unit(direction.tension);
    const center = x === 0.5 && y === 0.5;
    const distance = Math.max(Math.abs(2*x-1),Math.abs(2*y-1));
    const phrases = ranked(input,motifs), takes = rankedTakes(input);
    const authored = [...input.values()].flat();
    return [0,1,2].map(variant => {
      const faithful = variant===1;
      const style = faithful ? x : steer(x,rhythmStyles.get(plan?.rhythm) || 0);
      const touch = faithful ? y : steer(y,touchStyles.get(plan?.touch) || 0);
      const output = shapeSource(authored,center ? 0.5 : style,touch,variant);
      if (faithful && center) return sortNotes(output);
      const donor = takes[variant % (takes.length || 1)];
      arrange(output,input,phrases[variant],donor,style,touch,variant,faithful ? distance : 1,
        !faithful && plan?.rhythm==='broken');
      kickRun(output,touch,variant,!faithful && plan?.touch==='doubleKick');
      return sortNotes(output);
    });
  }

  window.beatSequence = { generate };
})();
