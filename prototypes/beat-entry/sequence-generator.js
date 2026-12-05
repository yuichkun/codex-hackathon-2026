(() => {
  'use strict';

  const allowed = new Set(window.beatKit.map(voice => voice.note));
  const metalwork = new Set([42,46,51]);
  const clamp = (n,lo,hi) => Math.min(hi,Math.max(lo,n));
  const axis = n => Number.isFinite(n) ? clamp(n,0,1) : .5;
  const at = e => e.step+(e.offset ?? 0);
  const order = (a,b) => a.step-b.step || a.note-b.note || at(a)-at(b);
  const cell = (note,t) => clamp(Math.round(2*t),0,31)*128+note;

  // Written additions to the preceding density tier. K = bass drum, B = backbeat
  // instrument, C = timekeeping cymbal, G = a deliberately quiet backbeat pickup.
  // Four quarter-note ride strokes and the skip between beats four and one form
  // the jazz clock. For metal, matched chugs repeat or answer after two beats.
  const [s1,s2,s3,s4] = [2,6,10,14].map(step => step+2/3);
  const jazz = [
    [
      {K:[0], B:[4,12], C:[0,4,8,12,s4]},
      {K:[8], G:[s1], C:[s2]},
      {K:[s2], G:[s3], C:[s1]},
      {K:[s4], B:[s2], C:[s3]}
    ],
    [
      {K:[0,8], B:[4,12], C:[0,4,s2,8,12]},
      {K:[s3], G:[s4], C:[s4]},
      {K:[s1], G:[s2], C:[s1]},
      {K:[s4], B:[s3], C:[s3]}
    ],
    [
      {K:[0,s3], B:[4,12], C:[0,4,s2,8,12]},
      {K:[8], G:[s3], C:[s4]},
      {K:[s4], G:[s1], C:[s3]},
      {K:[s2], B:[s4], C:[s1]}
    ]
  ];
  const pocket = [
    [
      {K:[0,8], B:[4,12], C:[0,4,8,12]},
      {K:[10], G:[7], C:[2,10]},
      {K:[6], G:[15], C:[6,14]},
      {K:[14], B:[10], C:[3,11]}
    ],
    [
      {K:[0,10], B:[4,12], C:[0,4,8,12]},
      {K:[8], G:[15], C:[6,14]},
      {K:[3], G:[7], C:[2,10]},
      {K:[11], B:[14], C:[5,13]}
    ],
    [
      {K:[0,7], B:[4,12], C:[0,4,8,12]},
      {K:[8,14], G:[3], C:[2,10]},
      {K:[6], G:[11], C:[6,14]},
      {K:[15], B:[7], C:[5,13]}
    ]
  ];
  const metal = [
    [ // Two clipped bass/cymbal chugs, then a backbeat in the gap. Repeat on beat three.
      {K:[0,2,8,10], B:[4,12], C:[0,2,8,10]},
      {K:[1,9], G:[11], C:[4,12]},
      {K:[3,11], G:[3], C:[6,14]},
      {K:[.5,1.5,8.5,9.5], G:[7], C:[1,9]}
    ],
    [ // Half-time drop on beat three; the second chug answers the first.
      {K:[0,6], B:[8], C:[0,4,8,12]},
      {K:[2,10], G:[7], C:[2,10]},
      {K:[1,11], G:[5], C:[6,14]},
      {K:[1.5,2.5,10.5,11.5], G:[13], C:[3,11]}
    ],
    [ // Anticipated downstrokes, repeated a half-bar apart; the tail breathes.
      {K:[0,3,8], B:[4,12], C:[0,4,8,12]},
      {K:[11], G:[3], C:[3,11]},
      {K:[2,10], G:[7], C:[2,10]},
      {K:[2.5,3.5,10.5,11.5], G:[11], C:[6,14]}
    ]
  ];

  function valid(e) {
    return e && allowed.has(e.note) && Number.isInteger(e.step) && e.step>=0 && e.step<16 &&
      Number.isFinite(at(e)) && at(e)>=0 && at(e)<16;
  }

  let lastLibrary, indexed = [], lastShape, ranked = [];
  function performedSources(input) {
    const library = window.beatPerformances?.getPatterns();
    if (lastLibrary!==library) {
      lastLibrary=library;
      indexed=(library || []).filter(p=>p.kind==='beat').map(p => {
        const events=p.events.filter(valid);
        return {events,keys:new Set(events.map(e=>cell(e.note,at(e))))};
      }).filter(take=>take.events.length);
      lastShape=null;
    }
    if (!indexed.length) return [];
    const keys=[...new Set(input.map(e=>cell(e.note,at(e))))].sort((a,b)=>a-b);
    const shape=keys.join(',');
    if (shape!==lastShape) {
      ranked=indexed.map(take=>{
        const coverage=keys.filter(k=>take.keys.has(k)).length/keys.length;
        return {take,score:coverage-.08*(1-keys.length/Math.max(take.keys.size,keys.length))};
      }).filter(choice=>choice.score>.35).sort((a,b)=>b.score-a.score).map(choice=>choice.take);
      lastShape=shape;
    }
    return ranked;
  }

  function priority(e) {
    const t=at(e);
    const near = ticks => ticks.some(p => Math.abs(t-p)<.16);
    const main = e.note===36 ? near([0,8]) : e.note===38 || e.note===39 ? near([4,8,12]) :
      metalwork.has(e.note) ? near([0,4,8,12]) : true;
    return (main ? 2 : 0)+(e.velocity ?? 96)/127;
  }

  function voiceClock(input, family) {
    if (family===pocket) return input;
    const from=family===jazz ? 42 : 51;
    const to=family===jazz ? 51 : 42;
    const plain=e=>e.note===from && !(e.offset ?? 0) && (e.velocity ?? 96)===96 && e.step%2===0;
    const clocks=input.filter(plain);
    const quarters=clocks.filter(e=>e.step%4===0).length;
    if (quarters<3 && !(clocks.length>=4 && new Set(clocks.map(e=>Math.floor(e.step/4))).size>=3)) return input;
    return input.map(e=>{
      if (!plain(e)) return e;
      const offset=family===jazz && e.step%4===2 ? 2/3 : 0;
      if (input.some(other=>other.note===to && Math.abs(at(other)-e.step-offset)<.26)) return e;
      return {...e,note:to,offset};
    });
  }

  function retained(input, tier) {
    if (tier>=2) return input;
    return [...allowed].flatMap(note => {
      const lane=input.filter(e=>e.note===note);
      if (lane.length<=4) return lane;
      const limit=(metalwork.has(note) ? 4 : 2)*(tier+1);
      return lane.sort((a,b)=>priority(b)-priority(a) || at(a)-at(b)).slice(0,limit);
    });
  }

  function level(role,t,family,y,variant,touch) {
    const strong = Math.abs(t/4-Math.round(t/4))<.08;
    const values = family===jazz ? {K:67,B:76,C:69,G:36}
      : family===metal ? {K:111,B:117,C:90,G:57} : {K:92,B:101,C:76,G:46};
    const beat = strong ? (role==='C' && t%8===4 ? 5 : 1) : role==='G' ? 0 : -11;
    const expression = touch==='brush' ? -4 : touch==='drive' ? 3 : touch==='doubleKick' && role==='K' ? 5 : 0;
    return clamp(Math.round(values[role]+beat+expression+(variant-1)*2+5*(y-.5)),1,127);
  }

  function room(output,note,t,tolerance) {
    if (output.some(e=>e.note===note && Math.abs(at(e)-t)<tolerance)) return false;
    if (note===36) return true;
    const simultaneous=output.filter(e=>e.note!==36 && e.note!==note && Math.abs(at(e)-t)<.16);
    if (metalwork.has(note) && simultaneous.some(e=>metalwork.has(e.note))) return false;
    return new Set(simultaneous.map(e=>e.note)).size<2;
  }

  function render(input, direction, plan, variant, sources) {
    const x=axis(direction.density), y=axis(direction.tension);
    if (variant===1 && x===.5 && y===.5) return input.map(e=>({...e}));
    const tier=Math.min(3,Math.floor(x*4));
    const family=y<.35 ? jazz : y>.65 ? metal : pocket;
    const shift=plan.rhythm==='swing' ? 1 : plan.rhythm==='broken' ? 2 : 0;
    const phrase=family[(variant+shift)%3];
    const tone=clamp(y,.045,.955)+(variant-1)*.045;
    const seed=retained(voiceClock(input,family),tier);
    const backbeat=seed.some(e=>e.note===39) && !seed.some(e=>e.note===38) ? 39 : 38;
    const clock=family===jazz ? 51 : 42;
    const output=seed.map(e=>{
      const role=e.note===36 ? 'K' : metalwork.has(e.note) ? 'C' : 'B';
      // Grid presses carry 96. Retain deliberate recorded/edited dynamics and timing.
      const velocity=(e.velocity ?? 96)===96 ? level(role,at(e),family,y,variant,plan.touch) : e.velocity;
      return {...e,velocity,tone};
    });
    const source=sources[variant%(sources.length || 1)];
    const authoredBack=seed.filter(e=>e.note===backbeat).map(at);
    const on = t => authoredBack.some(a=>Math.abs(a-t)<.25);
    let mainBack=phrase[0].B;
    if (family===metal) {
      if (on(8) && !on(4) && !on(12)) mainBack=[8];
      else if (on(4) || on(12)) mainBack=[4,12];
    }

    function add(role,t) {
      const note=role==='K' ? 36 : role==='C' ? clock : backbeat;
      if (!room(output,note,t,.26)) return;
      // Performed dynamics, flams and time offsets may articulate a written cell;
      // keep the straight metal figures and the late jazz skips recognizable.
      const tolerance=family===metal ? .12 : .30;
      const strokes=source?.events.filter(e=>e.note===note && Math.abs(at(e)-t)<=tolerance) || [];
      if (strokes.length) {
        let used=false;
        for (const e of strokes) {
          if (seed.some(a=>a.note===note && Math.abs(at(a)-at(e))<.26) || !room(output,note,at(e),.025)) continue;
          output.push(y===.5 ? {...e} : {...e,tone});
          used=true;
        }
        if (used) return;
      }
      const step=Math.floor(t);
      const velocity=level(role,t,family,y,variant,plan.touch);
      // The space cue leaves the turnaround open; the pocket cue leans on two
      // and four. Both keep the written clock and the selected density tier.
      const accent=plan.rhythm==='pocket' && (role==='B' || role==='C') && t%8===4 ? 6 :
        plan.rhythm==='space' && t%4!==0 ? -7 : 0;
      output.push({step,note,offset:t-step,velocity:clamp(velocity+accent,1,127),tone});
    }

    for (let layer=0;layer<=tier;layer++) {
      const bar=phrase[layer];
      for (const t of bar.K || []) add('K',t);
      for (const t of (layer===0 ? mainBack : bar.B) || []) add('B',t);
      for (const t of bar.C || []) add('C',t);
      for (const t of bar.G || []) {
        if (plan.rhythm!=='space' || t<10) add('G',t);
      }
    }
    // An explicitly entered auxiliary pad can borrow one cell of same-voice
    // playing in the middle pocket. Jazz/metal templates never compose 808/synth lines.
    if (family===pocket && tier>=2 && source) {
      for (const note of [39,45,46,50]) {
        if (!seed.some(e=>e.note===note) || note===backbeat) continue;
        const extras=source.events.filter(e=>e.note===note && !seed.some(a=>a.note===note && Math.abs(at(a)-at(e))<.26));
        const selected=extras.find(e=>room(output,note,at(e),.26));
        if (!selected) continue;
        for (const e of extras.filter(e=>e.step===selected.step)) {
          if (room(output,note,at(e),.025)) output.push(y===.5 ? {...e} : {...e,tone});
        }
      }
    }
    return output.sort(order);
  }

  function generate(events,direction={},plan={}) {
    const input=(Array.isArray(events) ? events : []).filter(valid).sort(order);
    if (!input.length) return [[],[],[]];
    const sources=performedSources(input);
    return [0,1,2].map(variant=>render(input,direction || {},plan || {},variant,sources));
  }

  window.beatSequence={generate};
})();
