(() => {
  'use strict';

  const kit = [36, 38, 42];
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
  ].map(rows => new Set(rows.flatMap((steps, lane) => steps.map(step => cell(step, kit[lane])))));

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
      const importance = id % 128 === 42 ? 0.6 : 1;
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
    const shape = [...input.keys()].sort((a,b) => a-b).join(',');
    if (shape !== lastShape) {
      nearest = ranked(input, donorGrids);
      lastShape = shape;
    }
    return nearest;
  }

  function velocity(base, tension) {
    // Preserve the entered dynamics at center. Below center soften the kit; above it
    // add attack while keeping a natural headroom difference between accents.
    const v = tension <= 0.5 ? base * (0.55 + 0.9 * tension)
      : base + (125 - base) * (tension - 0.5) * 1.45;
    return clamp(Math.round(v), 1, 127);
  }

  function feel(step, note, variation) {
    if (variation === 1 && step % 4) return -0.055;
    if (variation === 2 && (note === 38 || step % 2)) return 0.085;
    return 0;
  }

  function anchorHits(hits, donorHits, tension, variation) {
    // A button press has one neutral hit. In the closest take it can adopt the
    // drummer's articulation, while the user's expressive hits and flams stay theirs.
    const entered = hits[0];
    if (variation === 0 && donorHits && hits.length === 1 &&
      (entered.velocity === undefined || entered.velocity === 96) && !entered.offset) {
      return donorHits.map(hit => ({ step: entered.step, note: entered.note,
        offset: hit.offset ?? 0, velocity: velocity(hit.velocity, tension) }));
    }
    return hits.map(hit => {
      const { step, note } = hit;
      const base = Number.isFinite(hit.velocity) ? clamp(hit.velocity, 1, 127) : note === 42 ? 81 : 102;
      const accent = variation === 1 ? (step % 4 === 2 ? 4 : -3) : variation === 2 ? (step >= 8 ? 4 : -5) : 0;
      const offset = Number.isFinite(hit.offset) ? hit.offset : feel(step, note, variation);
      return { step, note, velocity: velocity(clamp(base + accent, 1, 127), tension), offset };
    });
  }

  function additionScore(step, note, input, motif, donor, variation) {
    const id = cell(step, note);
    const phase = step % 4;
    let meter;
    if (note === 42) {
      // Coarse pulse comes first, then the eighths, then sixteenth-note motion.
      meter = phase === (variation === 1 ? 2 : 0) ? 6 : step % 2 === 0 ? 4 : 0;
    } else if (note === 36) {
      meter = step === 0 ? 2.8 : step === 8 ? 2 : step % 4 === 2 ? 1.0 : 0;
    } else {
      meter = step === 4 || step === 12 ? 2.9 : phase === 3 ? 1.2 : 0;
    }
    // Pickups before an entered hit and answers across a half bar follow this sketch.
    const pickup = input.has(cell((step + 1) % 16, note)) ? 0.85 : 0;
    const reply = input.has(cell((step + 8) % 16, note)) ? 0.55 : 0;
    const style = variation === 1 && phase === 2 ? 0.8 : variation === 2 && step >= 10 ? 0.9 : 0;
    // Alternate otherwise equivalent subdivisions between the three arrangements.
    const tie = ((step * 7 + note * 3 + variation * 5) % 17) / 100;
    return meter + (motif.has(id) ? 1.65 : 0) + (donor?.has(id) ? 1.85 : 0) + pickup + reply + style + tie;
  }

  function additionBudget(note, density, existing, variation) {
    if (note === 42) {
      const floor = [0, 2, 4][variation];
      return Math.max(0, Math.round(floor + (16 - floor) * density ** 2) - existing);
    }
    const limit = (note === 36 ? [4, 6, 5] : [3, 4, 6])[variation];
    const base = Number((note === 36 && variation === 1) || (note === 38 && variation === 2));
    return base + Math.round(limit * density ** 1.65);
  }

  function addedHits(step, note, donor, tension, variation) {
    const ghost = note === 38 && step % 8 !== 4;
    const base = note === 36 ? 94 : note === 38 ? 100 : step % 4 === 0 ? 79 : 60;
    // A near-neutral pad accepts the take as played, including flams. At the extremes
    // keep compatible recorded dynamics, otherwise articulate this cell with the local kit.
    const compatible = donor?.every(hit => Number.isInteger(hit.velocity) && hit.velocity >= 1 && hit.velocity <= 127 &&
      (tension > 0.25 || hit.velocity <= 66) && (tension < 0.75 || (ghost ? hit.velocity <= 56 : hit.velocity >= (note === 42 ? 76 : 96))));
    if (compatible) return donor.map(hit => ({ step, note, velocity: hit.velocity, offset: hit.offset ?? 0 }));
    const strength = ghost ? Math.round(26 + 25 * tension + (step + variation) % 8) : velocity(base, tension);
    return [{ step, note, velocity: strength, offset: feel(step, note, variation) }];
  }

  function subHit(events, step, note, offset, strength) {
    if (events.some(e => e.step === step && e.note === note && Math.abs((e.offset ?? 0) - offset) < 0.12)) return;
    events.push({ step, note, velocity: strength, offset });
  }

  function generate(events, direction = {}) {
    const input = grid(Array.isArray(events) ? events : []);
    if (!input.size) return [[], [], []];
    const density = unit(direction.density), tension = unit(direction.tension);
    const phrases = ranked(input, motifs);
    const takes = rankedTakes(input);
    const original = kit.map(note => [...input.keys()].filter(id => id % 128 === note).length);

    return [0, 1, 2].map(variation => {
      const motif = phrases[variation];
      const donor = takes.length ? takes[variation % takes.length] : null;
      const output = [...input].flatMap(([id,hits]) => anchorHits(hits, donor?.get(id), tension, variation));
      for (const [lane, note] of kit.entries()) {
        const options = [];
        for (let step = 0; step < 16; step++) {
          if (!input.has(cell(step, note))) options.push({ step, score: additionScore(step, note, input, motif, donor, variation) });
        }
        options.sort((a, b) => b.score - a.score);
        const count = additionBudget(note, density, original[lane], variation);
        for (const { step } of options.slice(0, count)) {
          output.push(...addedHits(step, note, donor?.get(cell(step,note)), tension, variation));
        }
      }

      if (density >= 0.82) {
        // Half a sixteenth early gives 32nd-note pickups, including on a full grid.
        // Use just a few turns in the phrase so the pulse remains audible.
        subHit(output, [8, 10, 12][variation], 36, -0.5, velocity(67, tension));
        subHit(output, [12, 8, 15][variation], 38, -0.5, Math.round(32 + 22*tension));
        subHit(output, [8, 6, 12][variation], 42, -0.5, velocity(52, tension));
        if (density >= 0.94) subHit(output, 15, 42, -0.5, velocity(59, tension));
      }
      if (tension >= 0.7) {
        // A quiet grace note into the snare accent increases the dynamic contrast.
        const snares = output.filter(e => e.note === 38 && e.step > 0)
          .sort((a,b) => b.velocity-a.velocity || b.step-a.step);
        const accent = snares[0];
        if (accent) subHit(output, accent.step, 38, -0.32, Math.round(29 + 15*tension));
      }
      return sortNotes(output);
    });
  }

  window.beatSequence = { generate };
})();
