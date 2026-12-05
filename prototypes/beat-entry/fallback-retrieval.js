// Compare the four audible drum voices, then return the source performance in its original time.
(() => {
  'use strict';

  const attribution = Object.freeze({
    dataset: 'Groove MIDI Dataset v1.0.0',
    author: 'Google LLC',
    url: 'https://magenta.withgoogle.com/datasets/groove',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/'
  });

  // As in the performed-beat search, compare voice/onset pairs on 32nds.
  // Ranking ignores velocity and leaves even repeated hits in the source bar intact.
  function skeleton(events) {
    const cells = new Set();
    for (const hit of events) {
      const voice = window.beatFallbackKit.kitNote(hit.sourceNote ?? hit.note);
      const phase = hit.step + (hit.offset ?? 0);
      if (voice == null || !Number.isFinite(phase) || phase < 0 || phase >= 16) continue;
      const tick = Math.min(31, Math.round(phase * 2));
      cells.add(voice * 32 + tick);
    }
    return cells;
  }

  const weight = cell => Math.floor(cell / 32) >= 42 ? 0.6 : 1;
  function similarity(input, take) {
    let possible = 0, matched = 0, extra = 0;
    for (const cell of input) {
      const importance = weight(cell);
      possible += importance;
      if (take.has(cell)) matched += importance;
    }
    for (const cell of take) if (!input.has(cell)) extra++;
    // Prefer the keyed-in rhythm; the rest of the drummer's part breaks close ties.
    return (matched / possible) * (1 - 0.13 * extra / take.size);
  }

  let corpus = [];
  let loadRevision = 0;
  async function load(file) {
    const revision = ++loadRevision;
    const bars = await window.loadGrooveExamples({ file, sourceBars: true });
    if (revision !== loadRevision) return [];
    const indexed = bars.map(bar => ({ bar, cells: skeleton(bar.events) }));
    corpus = indexed.filter(take => take.cells.size);
    return bars;
  }

  function nearest(events) {
    const input = skeleton(events);
    if (!input.size) return [];
    return corpus.map(({ bar, cells }) => ({ ...bar, attribution, score: similarity(input, cells) }))
      .sort((a, b) => b.score - a.score || a.source.localeCompare(b.source) || a.bar - b.bar)
      .slice(0, 3);
  }

  window.beatFallbackRetrieval = Object.freeze({ load, nearest, attribution });
})();
