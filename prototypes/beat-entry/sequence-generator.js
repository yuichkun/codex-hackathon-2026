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
      if (pattern.has(id)) matches += importance;
    }
    for (const id of pattern.keys()) if (!input.has(id)) extra++;
    return matches / weight - 0.13 * extra / Math.max(1, pattern.size);
  }

  function ranked(input, choices) {
    return choices.map(pattern => ({ pattern, score: similarity(input, pattern) }))
      .sort((a, b) => b.score - a.score).map(entry => entry.pattern);
  }

  // Both source encodings (e.g. step=7,+.5 and step=8,-.5) represent
  // the same 32nd. The original offset and velocity stay on the event.
  const thirtySecond = e => clamp(Math.round(position(e)*2),0,31);
  const skeleton = events => new Set(events.map(e => cell(thirtySecond(e),e.note)));
  const quarterBeats = keys => new Set([...keys].map(key => Math.floor(Math.floor(key/128)/8)));

  // All characteristics come from the played bar itself, in sixteenth-note units.
  // The classifier never receives a MIDI filename, file or source note list.
  function indexTake(pattern, index) {
    const cells = grid(pattern.events);
    const events = [...cells.values()].flat().sort((a,b) => position(a)-position(b) || a.note-b.note);
    if (!events.length) return null;
    const keys = skeleton(events);
    const average = list => list.reduce((sum,value) => sum+value,0) / Math.max(1,list.length);
    const back = events.filter(e => !cymbals.has(e.note));
    const clocks = events.filter(e => cymbals.has(e.note) && position(e)%4 >= 1.5 && position(e)%4 <= 3.25);
    const kicks = events.filter(e => e.note === 36).map(position);
    const subdivision = n => Math.abs(n/4-Math.round(n/4))*4;
    const delayed = clocks.map(e => Math.max(0,1-Math.abs(position(e)%4-8/3)*2));
    const busy = Math.min(1, events.length/22);
    const offbeat = average(back.map(e => Math.min(1,subdivision(position(e)))));
    const touch = average(events.map(e => e.velocity)) / 127;
    const doubles = kicks.slice(1).filter((at,i) => at-kicks[i] >= .3 && at-kicks[i] <= 1.4).length;
    const roles = {
      space: 1-busy, pocket: 1-offbeat, swing: average(delayed),
      broken: offbeat, brush: 1-touch, natural: 1-Math.abs(touch-.64)*2,
      drive: touch, doubleKick: Math.min(1,doubles/2)
    };
    const fingerprint = events.map(e => [e.note,position(e),e.velocity].join('/')).join(',');
    return {cells,keys,events,busy,touch,roles,span:quarterBeats(keys),
      id: 'take-'+(index+1), fingerprint};
  }

  let lastLibrary, libraryTakes = [], lastShape, neighbours = [], lastRequest, lastRank;
  function rankedTakes(input, x, y, plan) {
    const library = window.beatPerformances?.getPatterns();
    if (!library?.length) return [];
    if (library !== lastLibrary) {
      lastLibrary = library;
      const seen = new Set();
      libraryTakes = library.filter(p => p.kind === 'beat').map(indexTake).filter(take => {
        if (!take || seen.has(take.fingerprint)) return false;
        seen.add(take.fingerprint);
        return true;
      });
      lastShape = null;
    }
    const keys = skeleton([...input.values()].flat());
    const shape = [...keys].sort((a,b) => a-b).join(',');
    if (shape !== lastShape) {
      const beats = quarterBeats(keys);
      const scores = libraryTakes.map(take => {
        const intrusions = beats.size >= 3 ? [...take.span].filter(b => !beats.has(b)).length : 0;
        return {take,fit: similarity(keys,take.keys)-.08*intrusions};
      }).sort((a,b) => b.fit-a.fit || a.take.fingerprint.localeCompare(b.take.fingerprint));
      // Only plausible neighbours compete on style. A matching skeleton always
      // wins over an unrelated performance with perfect swing or dynamics.
      const threshold = Math.max(.28,(scores[0]?.fit ?? 0)-.18);
      neighbours = scores.filter(choice => choice.fit >= threshold);
      // Bound continuous XY updates for large imports. Keep both nearest bars
      // and representatives of each style instead of truncating by file order.
      if (neighbours.length > 96) {
        const pool = new Set(neighbours.slice(0,32));
        for (const style of [...rhythmStyles.keys(),...touchStyles.keys()]) {
          const ordered = neighbours.slice().sort((a,b) => b.take.roles[style]-a.take.roles[style]);
          for (const item of ordered.slice(0,8)) pool.add(item);
        }
        neighbours = [...pool];
      }
      lastShape = shape;
      lastRequest = null;
    }
    if (!neighbours.length) return [];
    const rhythm = rhythmStyles.has(plan?.rhythm) ? plan.rhythm : x < .35 ? 'space' : x > .65 ? 'swing' : 'pocket';
    const touch = touchStyles.has(plan?.touch) ? plan.touch : y < .35 ? 'brush' : y > .8 ? 'doubleKick' : y > .65 ? 'drive' : 'natural';
    const request = [x,y,rhythm,touch].join('/');
    if (request === lastRequest) return lastRank;
    const byStyle = neighbours.map(({take,fit}) => ({take,fit, score: fit + .28*take.roles[rhythm]+.28*take.roles[touch]
      - .09*Math.abs(take.busy-x)-.09*Math.abs(take.touch-y)}))
      .sort((a,b) => b.score-a.score || a.take.fingerprint.localeCompare(b.take.fingerprint));
    // A mini-roll with identical onsets but a different file name is a poor
    // alternate. Prefer a different phrase within the pool of close performances.
    const chosen = [{...byStyle[0],rankScore:byStyle[0].score}];
    for (let rank=1; rank<3 && rank<byStyle.length; rank++) {
      let best, bestScore = -Infinity;
      for (const candidate of byStyle) {
        const {take,score} = candidate;
        if (chosen.some(item => item.take === take)) continue;
        const overlap = Math.max(...chosen.map(({take: previous}) => {
          let common = 0;
          for (const id of take.keys) if (previous.keys.has(id)) common++;
          return common / (take.keys.size+previous.keys.size-common);
        }));
        const adjusted = score-.18*overlap;
        if (adjusted > bestScore) { best=candidate; bestScore=adjusted; }
      }
      chosen.push({...best,rankScore:bestScore});
    }
    lastRequest = request;
    lastRank = chosen;
    return chosen;
  }

  function performedPreview(input, take, x, variant) {
    const authored = [...input.values()].flat();
    const beats = new Set(authored.map(e => Math.floor(position(e)/4)));
    const preserved = new Set();
    const matches = new Map();
    const pairs = authored.flatMap(mark =>
      [-128,0,128].flatMap(delta => take.cells.get(cell(mark.step,mark.note)+delta) || [])
        .map(event => ({mark,event,distance:Math.abs(position(mark)-position(event))})))
      .filter(pair => thirtySecond(pair.event)===thirtySecond(pair.mark))
      .sort((a,b) => a.distance-b.distance || position(a.mark)-position(b.mark) ||
        position(a.event)-position(b.event));
    for (const {mark,event} of pairs) {
      if (matches.has(mark) || preserved.has(event)) continue;
      matches.set(mark,event);
      preserved.add(event);
    }
    const output = [];
    // A close recorded stroke IS the entered stroke. Consume it once instead of
    // layering a 4–12 ms copy on top. Existing expressive input wins exactly.
    for (const mark of authored) {
      const near = matches.get(mark);
      const unaccented = (mark.velocity ?? 96) === 96 && !(mark.offset ?? 0);
      output.push(near && unaccented ? {...near} : {...mark,velocity:mark.velocity ?? 96});
    }
    const anchors = output.slice();
    const principal = new Set([36,38,39].filter(note => authored.filter(e => e.note===note).length >= 2));
    // A full vacant quarter in a sketch covering three beats is a strong rest
    // cue. A one- or two-hit seed gives too little evidence to infer a mute.
    const extras = take.events.filter(e => !preserved.has(e) &&
      (beats.size < 3 || beats.has(Math.floor(position(e)/4))) &&
      !(principal.has(e.note) && e.velocity >= 72) &&
      !anchors.some(a => a.note===e.note && (thirtySecond(a)===thirtySecond(e) || Math.abs(position(a)-position(e)) <= .28)));
    const budget = Math.max(4,Math.ceil(authored.length*(.55+x+(variant===2 ? .6 : .2))));
    // Admit cells up to the budget in accent order, retaining flams and velocities.
    const groups = [...grid(extras).values()].sort((a,b) =>
      (b[0].velocity-a[0].velocity) || position(a[0])-position(b[0]));
    let added = 0;
    for (const group of groups) {
      if (added + group.length > budget) continue;
      for (const e of group) {
        if (occupied(output,e.step,e.note,e.offset ?? 0)) continue;
        const hands = new Set(output.filter(a => a.note!==36 && a.note!==e.note &&
          Math.abs(position(a)-position(e)) < .15).map(a => a.note));
        if (e.note!==36 && hands.size>=2) continue;
        output.push({...e});
        added++;
      }
    }
    return sortNotes(output);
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

  function optionsFor(role, note, x, motif, input, phrase, broken) {
    const options = [];
    const jazz = Math.max(0, x * 2 - 1);
    for (let step=0; step<16; step++) {
      const phase = step % 4;
      // At the right edge the drums trade displaced accents across the bar. At
      // the left, new downstrokes dominate, leaving the intervening space open.
      const plain = role === 42 ? (phase===0 ? 4 : phase===2 ? 2 : 0)
        : role === 36 ? (step===0 || step===8 ? 4 : phase===0 ? 1.7 : 0)
        : (step===4 || step===12 ? 4 : phase===0 ? 1.5 : 0);
      const comp = phrase[role].includes(step) ? 5 : 0;
      const answer = input.has(cell((step+8)%16,note)) ? 0.4 : 0;
      const fracture = broken && step%4===3 ? 1.8 : 0;
      const score = (1-jazz)*plain + jazz*comp + (motif.has(cell(step,role)) ? 1.1 : 0) +
        fracture + answer;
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

  function addKitAccents(output, authored, backbone, x, touch, variant, amount, jazz) {
    const budget = Math.round((x < 0.3 ? 0 : (0.5 + x) * (variant === 2 ? 2 : 1)) * amount);
    if (!budget) return;
    const options = [];
    for (const [note, steps] of accents) {
      if (backbone.includes(note)) continue;
      const inPhrase = authored.has(note);
      const pairedTom = variant === 2 && x > 0.65 &&
        ((note === 45 && authored.has(50)) || (note === 50 && authored.has(45)));
      for (let step=0; step<16; step++) {
        const rank = steps.indexOf(step);
        if ((!inPhrase && !pairedTom) || rank < 0) continue;
        options.push({note,step,score: 3-rank/2+(inPhrase ? 1 : 0)});
      }
    }
    options.sort((a,b) => b.score-a.score || a.step-b.step || a.note-b.note);
    const used = new Set();
    for (const {note,step} of options) {
      if (used.size >= budget) break;
      if (used.has(note)) continue;
      const offset = cymbals.has(note) && step%4 === 2 ? jazz*2/3 : 0;
      const before = output.length;
      hit(output,step,note,offset,velocity(note === 39 ? 94 : cymbals.has(note) ? 74 : 83,touch),touch);
      if (output.length > before) used.add(note);
    }
  }

  function arrange(output, input, motif, x, touch, variant, amount, broken) {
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
      for (const {step} of optionsFor(role,note,x,motif,input,phrase,broken)) {
        if (added >= wanted) break;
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

    addKitAccents(output,authored,backbone,x,touch,variant,amount,jazz);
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
    const neutral = x === 0.5 && y === 0.5;
    const takes = rankedTakes(input,x,y,plan);
    const authored = [...input.values()].flat();
    const original = sortNotes(authored.map(e => ({...e})));
    if (takes.length) {
      // The middle audition is the authored performance. Outer auditions use the
      // best and contrasting close take; the third ranked take is a backup when
      // pruning leaves two auditions indistinguishable.
      const left = performedPreview(input,takes[0].take,x,0);
      let right = performedPreview(input,(takes[1] || takes[0]).take,x,2);
      if (takes[2] && JSON.stringify(left) === JSON.stringify(right)) right=performedPreview(input,takes[2].take,x,2);
      return [left,original,right];
    }
    const phrases = ranked(input,motifs);
    return [0,1,2].map(variant => {
      if (variant===1) return original;
      const style = steer(x,rhythmStyles.get(plan?.rhythm) || 0);
      const touch = steer(y,touchStyles.get(plan?.touch) || 0);
      const output = shapeSource(authored,neutral ? 0.5 : style,touch,variant);
      arrange(output,input,phrases[variant],style,touch,variant,1,plan?.rhythm==='broken');
      kickRun(output,touch,variant,plan?.touch==='doubleKick');
      return sortNotes(output);
    });
  }

  // Session-local IDs let a local A/B harness inspect the top three without
  // exposing a source filename or sending performances to Decisions.
  function shortlist(events, direction = {}, plan = {}) {
    const input = grid(Array.isArray(events) ? events : []);
    if (!input.size) return [];
    return rankedTakes(input,unit(direction.density),unit(direction.tension),plan)
      .map(({take,fit,score,rankScore}) => ({id:take.id,fit,score:rankScore,
        styleAdjustment:score-fit, overlapPenalty:score-rankScore,
        hits:take.events.length, density:take.busy, intensity:take.touch,
        swing:take.roles.swing, syncopation:take.roles.broken}));
  }

  function audition(events, direction = {}, plan = {}, id) {
    const input = grid(Array.isArray(events) ? events : []);
    if (!input.size) return null;
    const x = unit(direction.density);
    const ranked = rankedTakes(input,x,unit(direction.tension),plan);
    const index = ranked.findIndex(({take}) => take.id===id);
    return index<0 ? null : performedPreview(input,ranked[index].take,x,index===0 ? 0 : 2);
  }

  window.beatSequence = {generate, shortlist, audition};
})();
