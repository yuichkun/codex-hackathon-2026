(() => {
  'use strict';
  const kit = [36, 38, 42];
  const colors = new Set(['red', 'blue', 'yellow']);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const unit = v => Number.isFinite(v) ? clamp(v, 0, 1) : 0.5;
  const key = (step, note) => step * 128 + note;
  const sortEvents = events => events.sort((a, b) => a.step - b.step || a.note - b.note);

  function randomFor(value) {
    let state = 2166136261;
    for (const char of JSON.stringify(value)) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  // A sixteenth-note cell is one onset, even if a vertical stroke leaves many dots there.
  function phrases(marks) {
    const groups = new Map();
    for (const mark of marks || []) {
      if (!mark || !colors.has(mark.color) || !Number.isFinite(mark.x) || !Number.isFinite(mark.y)) continue;
      const step = clamp(Math.round(mark.x * 16), 0, 15);
      const y = clamp(mark.y, 0, 1);
      if (!groups.has(mark.color)) groups.set(mark.color, new Map());
      const cells = groups.get(mark.color);
      const cell = cells.get(step) || { lo: y, hi: y };
      cell.lo = Math.min(cell.lo, y);
      cell.hi = Math.max(cell.hi, y);
      cells.set(step, cell);
    }
    return Array.from(groups, ([color, cells]) => ({
      color,
      hits: Array.from(cells, ([step, cell]) => ({ step, y: (cell.lo + cell.hi) / 2 }))
        .sort((a, b) => a.step - b.step)
    }));
  }

  function roleScore(hits, note) {
    const fraction = predicate => hits.filter(predicate).length / hits.length;
    const height = hits.reduce((sum, hit) => sum + hit.y, 0) / hits.length;
    const dense = Math.min(1, hits.length / 9);
    if (note === 36) return 1.6 * height + 2.3 * fraction(h => h.step % 8 === 0) + 0.6 * (1 - dense);
    if (note === 38) return 1.1 * (1 - Math.abs(2 * height - 1)) + 2.8 * fraction(h => h.step % 8 === 4) + 0.55 * (1 - dense);
    return 1.6 * (1 - height) + 1.8 * dense + 0.65 * fraction(h => h.step % 4 !== 0);
  }

  function infer(marks) {
    const groups = phrases(marks).sort((a, b) => {
      const aShape = JSON.stringify(a.hits), bShape = JSON.stringify(b.hits);
      return aShape < bShape ? -1 : aShape > bShape ? 1 : 0;
    });
    let bestScore = -Infinity;
    let mapping = {};
    // At most six assignments. Evaluate the complete kit rather than reserving a role for a hue.
    function assign(index, available, current, score) {
      if (index === groups.length) {
        if (score > bestScore) {
          bestScore = score;
          mapping = { ...current };
        }
        return;
      }
      const { color, hits } = groups[index];
      for (const note of available) {
        current[color] = note;
        assign(index + 1, available.filter(n => n !== note), current, score + roleScore(hits, note));
      }
    }
    assign(0, kit, {}, 0);
    return mapping;
  }

  // Meter-conditioned priors for a kick, a backbeat, and an eighth-note hat.
  function meter(note, step) {
    const s = step % 16;
    if (note === 36) {
      if (s === 0) return 0.94;
      if (s === 8) return 0.71;
      if (s % 4 === 2) return 0.23;
      return s === 7 || s === 15 ? 0.17 : 0.07;
    }
    if (note === 38) {
      if (s % 8 === 4) return 0.96;
      return s === 3 || s === 11 || s === 15 ? 0.17 : 0.045;
    }
    if (s % 4 === 0) return 0.77;
    return s % 2 === 0 ? 0.70 : 0.14;
  }

  function velocity(note, step, tension, offset = 0) {
    const base = note === 36 ? 70 : note === 38 ? 59 : 47;
    return clamp(Math.round(base + 26 * meter(note, step) + 22 * tension + offset), 1, 127);
  }

  function generate(marks, direction = {}, mapping = infer(marks)) {
    const fixed = new Map();
    const density = unit(direction.density);
    const tension = unit(direction.tension);
    for (const { color, hits } of phrases(marks)) {
      const note = mapping[color];
      if (!kit.includes(note)) continue;
      for (const { step, y } of hits) fixed.set(key(step, note), { step, note, y });
    }
    if (!fixed.size) return [];
    const anchor = sortEvents([...fixed.values()]);
    return [0, 1, 2].map(variation => {
      const random = randomFor([anchor, variation]);
      const accent = [0, -5, 5][variation];
      const events = anchor.map(({ step, note, y }) => ({
        step, note, velocity: velocity(note, step, tension, accent + (0.5 - y) * 14)
      }));
      const targets = [2 + 4 * density, 2 + 2 * density, 3 + 9 * density];
      for (const [i, note] of kit.entries()) {
        const options = [];
        for (let step = 0; step < 16; step++) {
          if (fixed.has(key(step, note))) continue;
          const offbeat = step % 4 === 2;
          const pickup = step % 4 === 3;
          const phrasing = variation === 1 && offbeat ? 0.30 : variation === 2 && pickup ? 0.34 : 0;
          const score = meter(note, step) + phrasing + (pickup ? tension * 0.23 : 0) + random() * 0.38;
          options.push({ step, score });
        }
        options.sort((a, b) => b.score - a.score);
        const extraPickup = (variation === 1 && note === 36) || (variation === 2 && note === 42);
        const add = Math.max(0, Math.round(targets[i]) - (16 - options.length)) + Number(extraPickup);
        for (const { step } of options.slice(0, add)) {
          events.push({ step, note, velocity: velocity(note, step, tension, accent + (random() - 0.5) * 10) });
        }
      }
      return sortEvents(events);
    });
  }

  // A separate onset model for each instrument. Fit the bar phase and the two preceding
  // sixteenths, pooling sparse phase observations by subdivision and smoothing toward meter().
  function learn(events, length, note, hidden) {
    const grid = new Map(events.filter(e => e.note === note).map(e => [e.step, e.velocity]));
    const counts = n => Array.from({ length: n }, () => ({ seen: 0, hits: 0, loudness: 0 }));
    const phase = counts(16), subdivision = counts(4), transitions = counts(4);
    let total = 0, seen = 0;
    for (let step = 0; step < length; step++) {
      if (hidden(step)) continue;
      const hit = grid.get(step) || 0;
      seen++;
      if (hit) total++;
      const buckets = [phase[step % 16], subdivision[step % 4]];
      if (step >= 2 && !hidden(step - 1) && !hidden(step - 2)) {
        const history = Number(grid.has(step - 1)) + 2 * Number(grid.has(step - 2));
        buckets.push(transitions[history]);
      }
      for (const bucket of buckets) {
        bucket.seen++;
        if (hit) {
          bucket.hits++;
          bucket.loudness += hit;
        }
      }
    }
    const rate = (total + 1) / (seen + 4);
    return (step, previous, density, tension) => {
      const bar = phase[step % 16], beat = subdivision[step % 4], past = transitions[previous];
      const prior = meter(note, step);
      const beatRate = (beat.hits + 3 * prior) / (beat.seen + 3);
      const phaseRate = (bar.hits + 1.4 * prior + 0.7 * beatRate) / (bar.seen + 2.1);
      const transitionRate = (past.hits + 3 * rate) / (past.seen + 3);
      const p = clamp(phaseRate + 0.35 * (transitionRate - rate), 0.018, 0.982);
      const odds = p / (1 - p) * (0.45 + 1.3 * density) * (step % 2 ? 0.8 + 0.5 * tension : 1);
      const level = (bar.loudness + 2 * velocity(note, step, tension)) / (bar.hits + 2);
      return { p: odds / (1 + odds), level };
    };
  }

  function drawRange(context, length, start, end, notes, direction, seed, mask) {
    const random = randomFor(seed);
    const active = new Set(context.filter(e => !mask(e.step) || !notes.includes(e.note)).map(e => key(e.step, e.note)));
    const models = notes.map(note => learn(context, length, note, mask));
    const density = unit(direction.density), tension = unit(direction.tension);
    const output = [];
    for (let step = start; step < end; step++) {
      for (const [i, note] of notes.entries()) {
        const history = Number(active.has(key(step - 1, note))) + 2 * Number(active.has(key(step - 2, note)));
        const { p, level } = models[i](step, history, density, tension);
        if (random() < p) {
          const event = { step, note, velocity: clamp(Math.round(level + (random() - 0.5) * 16), 1, 127) };
          output.push(event);
          active.add(key(step, note));
        }
      }
    }
    return output;
  }

  const copy = events => (events || []).map(event => ({ ...event }));

  function extend(events, oldBars, newBars, direction = {}) {
    const start = Math.max(0, Math.floor(oldBars)) * 16;
    const end = Math.max(0, Math.floor(newBars)) * 16;
    const source = sortEvents(copy(events).filter(e => e.step >= 0 && e.step < Math.min(start, end)));
    if (end <= start || !source.length) return source;
    const notes = kit.filter(note => source.some(e => e.note === note));
    const extra = drawRange(source, start, start, end, notes, direction, ['extend', source, start], () => false);
    const soundingBars = new Set(extra.map(e => Math.floor(e.step / 16)));
    const random = randomFor(['anchor', source, start]);
    for (let bar = start / 16; bar < end / 16; bar++) {
      if (soundingBars.has(bar)) continue;
      // A very sparse fit can sample sixteen rests. Carry one source accent into that bar.
      const accent = source[Math.floor(random() * source.length)];
      extra.push({ ...accent, step: bar * 16 + accent.step % 16 });
    }
    return source.concat(sortEvents(extra));
  }

  function inpaint(events, selection = {}, direction = {}, seed = 0) {
    const source = sortEvents(copy(events));
    const start = Math.max(0, Math.floor(selection.start));
    const end = Math.max(0, Math.floor(selection.end));
    const selected = new Set(selection.notes || []);
    const notes = kit.filter(note => selected.has(note));
    if (!(end > start) || !notes.length) return source;
    const length = Math.ceil(Math.max(end, (source.at(-1)?.step ?? -1) + 1) / 16) * 16;
    const mask = step => step >= start && step < end;
    const covered = e => mask(e.step) && notes.includes(e.note);
    const old = source.filter(covered);
    const changed = drawRange(source, length, start, end, notes, direction,
      ['inpaint', seed, start, end, notes, source], mask);
    // Even a single-cell edit must change the sound if the model draws the same occupancy.
    if (old.length === changed.length && old.every((e, i) => e.step === changed[i].step && e.note === changed[i].note)) {
      if (changed.length) {
        const hit = changed[0];
        hit.velocity = old[0].velocity > 72 ? old[0].velocity - 22 : old[0].velocity + 22;
      } else {
        changed.push({ step: start, note: notes[0], velocity: velocity(notes[0], start, unit(direction.tension)) });
      }
    }
    return sortEvents(source.filter(e => !covered(e)).concat(changed));
  }

  window.beatRhythm = { infer, generate, extend, inpaint };
})();
