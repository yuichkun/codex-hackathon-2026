(() => {
  'use strict';
  const kit = [36, 38, 42];
  const host = window;
  const indexedTakes = new WeakMap();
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

  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  // Coordinates are only used to compare marks with each other. A phrase can be
  // drawn at any location, squeezed horizontally, or drawn above another phrase.
  function sketchGroups(marks) {
    const valid = (marks || []).filter(m => m && colors.has(m.color) && Number.isFinite(m.x) && Number.isFinite(m.y));
    if (!valid.length) return [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const {x, y} of valid) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const streams = new Map();
    for (const {color, x, y} of valid) {
      if (!streams.has(color)) streams.set(color, []);
      streams.get(color).push({
        x: maxX === minX ? 0 : (x - minX) / (maxX - minX),
        y: maxY === minY ? 0.5 : (y - minY) / (maxY - minY)
      });
    }
    return Array.from(streams, ([color, points]) => {
      points.sort((a, b) => a.x - b.x);
      const hits = [];
      for (const point of points) {
        const last = hits.at(-1);
        if (last && point.x - last.x <= 0.004) continue; // one horizontal onset for a vertical stroke
        hits.push(point);
      }
      return { color, hits, height: median(points.map(p => p.y)) };
    }).sort((a, b) => a.hits.length - b.hits.length || b.height - a.height || a.hits[0].x - b.hits[0].x);
  }

  function findPulse(groups) {
    let best = null;
    for (const group of groups) {
      const hits = group.hits;
      // A long, contiguous stream is a subdivision cue, not four arbitrary bass beats.
      if (hits.length < 4 || hits.length > 12) continue;
      for (let i = 0; i + 3 < hits.length; i++) {
        for (let j = i + 3; j < Math.min(i + 6, hits.length); j++) {
          const start = hits[i].x, period = (hits[j].x - start) / 3;
          const distance = beat => Math.min(...hits.map(h => Math.abs((h.x - start) / period - beat)));
          const error = Math.max(distance(1), distance(2));
          if (error > 0.19) continue;
          // Six or more consecutive marks at this rate suggest a fast repeated part.
          const neighbors = [-2, -1, 4, 5].filter(beat => distance(beat) < 0.19).length;
          if (neighbors >= 2) continue;
          let inside = 0, total = 0;
          for (const other of groups) {
            for (const hit of other.hits) {
              const beat = (hit.x - start) / period;
              if (beat >= -0.22 && beat < 4) inside++;
              total++;
            }
          }
          const score = 2 * inside / total + 4 / hits.length - 1.5 * error
            - 0.65 * (j - i - 3) - 0.45 * neighbors + 0.12 * group.height;
          if (!best || score > best.score) best = { group, start, period, score };
        }
      }
    }
    return best;
  }

  function analyze(marks) {
    const groups = sketchGroups(marks);
    const pulse = findPulse(groups);
    for (const group of groups) {
      const phases = group.hits.map(h => (h.x - (pulse?.start ?? 0)) / (pulse?.period ?? 0.25))
        .filter(p => p >= -0.24 && p < 4.18);
      const gaps = phases.slice(1).map((p, i) => p - phases[i]);
      const gap = gaps.length ? median(gaps) : 4;
      group.count = phases.length;
      group.division = phases.length >= 8 && gap <= 0.36 ? 4 : phases.length >= 4 && gap <= 0.66 ? 2 : 1;
      // Snap within the inferred pulse frame for similarity scoring only. Repeated
      // brush marks at a phase do not add votes or oblige the generator to play it.
      group.cues = [...new Set(phases.map(phase => clamp(Math.round(4 * phase), 0, 15)))];
      group.accents = [0, 0, 0, 0];
      for (const phase of phases) {
        const nearest = Math.round(phase);
        if (nearest >= 0 && nearest < 4 && Math.abs(phase - nearest) <= 0.21) group.accents[nearest] = 1;
      }
    }
    return { groups, pulse: pulse?.group ?? null };
  }

  function roleScore(group, note, sketch) {
    const { count, height, division } = group;
    const busy = Math.min(1, count / 8);
    if (note === 36) return (group === sketch.pulse ? 9 : 0) + 1.3 * height + 0.5 * (1 - busy)
      + (sketch.groups.length === 1 && count <= 3 ? 1.5 : 0);
    if (note === 38) return 1.3 * (1 - Math.min(1, Math.abs(count - 2) / 5)) + 0.5 * (1 - Math.abs(2 * height - 1));
    return 1.4 * busy + 0.75 * (division - 1) + 0.8 * (1 - height);
  }

  function assignRoles(sketch) {
    let bestScore = -Infinity, mapping = {};
    function assign(index, available, current, score) {
      if (index === sketch.groups.length) {
        if (score > bestScore) { bestScore = score; mapping = { ...current }; }
        return;
      }
      const group = sketch.groups[index];
      for (const note of available) {
        current[group.color] = note;
        assign(index + 1, available.filter(n => n !== note), current, score + roleScore(group, note, sketch));
      }
    }
    assign(0, kit, {}, 0);
    return mapping;
  }

  function infer(marks) { return assignRoles(analyze(marks)); }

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

  // Index only the nominal onset for search. Keep every original hit in a selected
  // cell: two strikes quantized to the same snare cell may be an intentional flam.
  function takeCells(take) {
    if (indexedTakes.has(take)) return indexedTakes.get(take);
    const cells = new Map();
    for (const event of take.events) {
      const id = key(event.step, event.note);
      if (!cells.has(id)) cells.set(id, []);
      cells.get(id).push(event);
    }
    indexedTakes.set(take, cells);
    return cells;
  }

  function matchTakes(kind, query, direction, accepts, guide = []) {
    const guideCells = new Set(guide.map(e => key(e.step, e.note)));
    const wanted = new Set(query.map(e => key(e.step % 16, e.note)));
    const times = new Set(query.map(e => e.step % 16));
    const halves = [0, 0];
    const perVoice = new Map();
    for (const id of wanted) {
      halves[Math.floor(id / (128 * 8))]++;
      const note = id % 128;
      perVoice.set(note, (perVoice.get(note) || 0) + 1);
    }
    const density = unit(direction.density);
    const tension = unit(direction.tension);
    const ranked = [];
    for (const take of host.beatPerformances?.getPatterns() || []) {
      if (take.kind !== kind || !take.events.length) continue;
      const cells = takeCells(take);
      const matched = [0, 0];
      let sameTime = 0, voiceCoverage = 0, guideHits = 0, weakBeats = 0, eligible = false;
      for (const [id, events] of cells) {
        const { note, step } = events[0];
        if (!accepts || accepts(step, note)) eligible = true;
        if (wanted.has(id)) {
          matched[Math.floor(step / 8)]++;
          voiceCoverage += 1 / perVoice.get(note);
        }
        if (guideCells.has(id)) guideHits++;
        if (times.has(step)) sameTime++;
        if (step % 2) weakBeats++;
      }
      if (!eligible) continue;
      const targetSize = 7 + 16 * density;
      // Give a sparse answer in the second half as much weight as a densely drawn call.
      const coverage = halves.reduce((sum, count, i) => sum + (count ? matched[i] / count : 0), 0)
        / Math.max(1, halves.filter(Boolean).length);
      const score = coverage + voiceCoverage / Math.max(1, perVoice.size) + 0.35 * sameTime / cells.size
        + 0.16 * guideHits / Math.max(1, guideCells.size)
        - 0.32 * Math.abs(cells.size - targetSize) / 24 - 0.18 * Math.abs(weakBeats / cells.size - tension * 0.55);
      ranked.push({ cells, score });
    }
    ranked.sort((a, b) => b.score - a.score);
    return ranked.filter(take => take.score >= ranked[0].score - 0.24);
  }

  function copyHits(hits, step) {
    return hits.map(hit => ({ step, note: hit.note, offset: hit.offset, velocity: hit.velocity }));
  }

  function generate(marks, direction = {}, mapping) {
    const sketch = analyze(marks);
    if (!sketch.groups.length) return [];
    mapping = mapping || assignRoles(sketch);
    const layers = new Map(sketch.groups.map(group => [mapping[group.color], group]));
    const density = unit(direction.density), tension = unit(direction.tension);
    const floor = sketch.pulse !== null && mapping[sketch.pulse.color] === 36;
    const hats = layers.get(42);
    const fine = hats?.division === 4;
    const emphasis = layers.get(38)?.accents || [0, 0, 0, 0];
    const guide = [];
    const cue = (note, steps) => steps.forEach(step => guide.push({ step, note }));
    cue(36, floor ? [0, 4, 8, 12] : [0, 8]);
    cue(38, [4, 12]);
    for (let step = 0; step < 16; step += fine ? 1 : 2) cue(42, [step]);
    for (let beat = 0; beat < 4; beat++) if (emphasis[beat]) cue(38, [beat * 4 + 3]);
    const relative = [];
    for (const [note, group] of layers) {
      for (const step of group.cues) relative.push({ step, note });
    }
    const beats = matchTakes('beat', relative, direction, null, guide);
    // A categorical seed makes redraws with the same rhythmic relationships sound alike.
    const shape = kit.map(note => {
      const g = layers.get(note);
      return g ? [g.division, g.cues, g.accents] : null;
    });
    return [0, 1, 2].map(variation => {
      const donor = beats.length ? beats[variation % beats.length].cells : null;
      const random = randomFor([floor, shape, variation]);
      const events = [];
      const targets = [
        floor ? 4 + Math.round(2 * Math.max(0, density - 0.5)) : 2 + Math.round(3 * density),
        2 + Math.round(2 * density),
        Math.min(16, (fine ? 12 : floor ? 6 : 3) + Math.round((fine ? 8 : 9) * density))
      ];
      // The two answers differ in instrumentation even for a single imported take.
      if (variation === 1) targets[floor ? 1 : 0]++;
      if (variation === 2) {
        if (floor && targets[2] <= 14) targets[2] += 2;
        else targets[1] += floor ? 2 : 1;
      }
      for (const [i, note] of kit.entries()) {
        const options = [];
        for (let step = 0; step < 16; step++) {
          const beat = Math.floor(step / 4), phase = step % 4;
          const pulseKick = note === 36 && floor && phase === 0;
          const backbeat = note === 38 && step % 8 === 4;
          let hits = donor?.get(key(step, note));
          // A quiet recorded grace note is not the four-on-the-floor downstroke.
          if (pulseKick && hits && !hits.some(hit => hit.velocity >= 78)) hits = null;
          const pickupKick = floor && note === 36 && !pulseKick;
          if (pickupKick && hits?.some(hit => hit.velocity >= 78)) hits = null;
          let score = meter(note, step) + (hits ? 0.85 : 0) + random() * 0.24;
          if (layers.get(note)?.cues.includes(step)) score += 0.48;
          if (pulseKick || backbeat || (note === 36 && step === 0)) score += 5;
          if (note === 42 && floor && phase === 2) score += 0.34;
          if (phase === 3) score += tension * 0.35 + (emphasis[beat] ? 0.34 : 0);
          if (variation === 1 && phase === 2 || variation === 2 && phase === 3) score += 0.32;
          options.push({ step, hits, score, pulseKick, pickupKick });
        }
        options.sort((a, b) => b.score - a.score);
        for (const { step, hits, pulseKick, pickupKick } of options.slice(0, targets[i])) {
          if (hits) events.push(...copyHits(hits, step));
          else {
            const lift = emphasis[Math.floor(step / 4)] ? 7 : 0;
            let level = velocity(note, step, tension, lift + (random() - 0.5) * 12);
            if (pulseKick) level = Math.round(91 + 18 * tension + lift);
            if (pickupKick) level = Math.round(53 + 18 * tension);
            events.push({ step, note, velocity: level });
          }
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

  function rangePerformance(kind, context, start, end, notes, direction, variation, mask) {
    const cells = new Map(), required = new Set();
    const query = context.filter(e => !mask(e.step) || !notes.includes(e.note));
    function addTake(type, lo, hi, shift, choice) {
      const accepts = (step, note) => step + shift >= lo && step + shift < hi && notes.includes(note);
      const matches = matchTakes(type, query, direction, accepts);
      if (!matches.length) return false;
      const take = matches[Math.abs(choice) % Math.min(4, matches.length)];
      const keys = [];
      for (const hits of take.cells.values()) {
        const { step, note } = hits[0];
        if (!accepts(step, note)) continue;
        const id = key(step + shift, note);
        cells.set(id, hits);
        keys.push(id);
      }
      // Give even a sparse one-cell edit a performed hit when its chosen take contains one.
      required.add(keys[Math.abs(choice) % keys.length]);
      return true;
    }
    for (let lo = start; lo < end;) {
      const bar = Math.floor(lo / 16);
      const hi = Math.min(end, (bar + 1) * 16);
      const choice = variation + bar;
      if (kind === 'fill') {
        // Prefer the same metric position. A fill at the end of its source bar can
        // also answer a shorter selection earlier in the destination bar.
        if (!addTake('fill', lo, hi, bar * 16, choice) && !addTake('fill', lo, hi, hi - 16, choice)) {
          addTake('beat', lo, hi, bar * 16, choice);
        }
      } else {
        addTake('beat', lo, hi, bar * 16, choice);
        if (hi === end && unit(direction.tension) >= 0.5) addTake('fill', Math.max(lo, hi - 4), hi, bar * 16, choice);
      }
      lo = hi;
    }
    return { cells, required };
  }

  function drawRange(context, length, start, end, notes, direction, seed, mask, performance) {
    const random = randomFor(seed);
    const active = new Set(context.filter(e => !mask(e.step) || !notes.includes(e.note)).map(e => key(e.step, e.note)));
    const models = notes.map(note => learn(context, length, note, mask));
    const density = unit(direction.density), tension = unit(direction.tension);
    const output = [];
    for (let step = start; step < end; step++) {
      for (const [i, note] of notes.entries()) {
        const history = Number(active.has(key(step - 1, note))) + 2 * Number(active.has(key(step - 2, note)));
        const { p, level } = models[i](step, history, density, tension);
        const id = key(step, note);
        const hits = performance.cells.get(id);
        const probability = hits ? p + (1 - p) * (0.3 + 0.4 * density) : p;
        if (random() < probability || performance.required.has(id)) {
          if (hits) output.push(...copyHits(hits, step));
          else output.push({ step, note, velocity: clamp(Math.round(level + (random() - 0.5) * 16), 1, 127) });
          active.add(id);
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
    const unmasked = () => false;
    const performance = rangePerformance('beat', source.filter(e => e.step >= start - 16),
      start, end, notes, direction, 0, unmasked);
    const extra = drawRange(source, start, start, end, notes, direction, ['extend', source, start], unmasked, performance);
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
    // An early strike assigned to the first highlighted cell can sound before
    // the selection. Keep it intact; never clamp or move the drummer's pickup.
    const soundsInside = e => mask(e.step + (e.offset ?? 0));
    const covered = e => mask(e.step) && soundsInside(e) && notes.includes(e.note);
    const old = source.filter(covered);
    const choice = Math.floor(randomFor(seed)() * 0x10000);
    const nearby = source.filter(e => e.step >= start - 16 && e.step < end + 16);
    const performance = rangePerformance('fill', nearby, start, end, notes, direction, choice, mask);
    const changed = drawRange(source, length, start, end, notes, direction,
      ['inpaint', seed, start, end, notes, source], mask, performance).filter(soundsInside);
    // Even a single-cell edit must change the sound if the model draws the same occupancy.
    if (!performance.cells.size && old.length === changed.length
      && old.every((e, i) => e.step === changed[i].step && e.note === changed[i].note)) {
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
