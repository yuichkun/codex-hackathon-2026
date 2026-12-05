(() => {
  'use strict';
  const rhythms = ['space', 'pocket', 'swing', 'broken'];
  const touches = ['brush', 'natural', 'drive', 'doubleKick'];
  const cache = new Map();
  let active = null;
  let retryAfter = 0;

  // Only the current 16-step editor grid and pad are transportable. Performed MIDI
  // files, example libraries, velocity, microtiming, and filenames remain local.
  function serialize(inputEvents, direction) {
    if (!Array.isArray(inputEvents) || !direction || !window.beatKit) return null;
    const voices = new Set(window.beatKit.map(voice => voice.note));
    const {density, tension} = direction;
    if (![density, tension].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return null;
    const cells = new Map();
    for (const hit of inputEvents) {
      if (!hit || typeof hit.step !== 'number' || !Number.isInteger(hit.step * 2) || !voices.has(hit.note)) continue;
      const step = hit.step + (hit.offset === 0.5 ? 0.5 : 0);
      if (step < 0 || step >= 16) continue;
      cells.set(step * 128 + hit.note, {step, note: hit.note});
    }
    if (!cells.size) return null;
    const events = [...cells.values()].sort((a, b) => a.step - b.step || a.note - b.note);
    return JSON.stringify({events, direction: {density: Math.round(density * 100) / 100,
      tension: Math.round(tension * 100) / 100}});
  }

  // The local candidates remain playable while this optional refinement is pending.
  // Only a successful, current result calls onResult. Cancel on close or a region change.
  function recommend(inputEvents, direction, onResult) {
    active?.cancel();
    const body = serialize(inputEvents, direction);
    if (!body || typeof onResult !== 'function') return () => {};
    const cached = cache.get(body);
    if ((!cached || cached.until <= Date.now()) && Date.now() < retryAfter) return () => {};
    const controller = new AbortController();
    let timer;
    const job = {
      cancel() {
        clearTimeout(timer);
        controller.abort();
        if (active === job) active = null;
      }
    };
    active = job;
    function deliver(plan) {
      if (active !== job || controller.signal.aborted) return;
      active = null;
      onResult(plan);
    }
    if (cached && cached.until > Date.now()) {
      queueMicrotask(() => deliver(cached.plan));
    } else {
      cache.delete(body);
      timer = setTimeout(async () => {
        const timeout = setTimeout(() => controller.abort(), 8000);
        let plan;
        try {
          const res = await fetch('/api/groove-decision', {
            method: 'POST', credentials: 'same-origin', redirect: 'error',
            headers: {'Content-Type': 'application/json'}, body, signal: controller.signal
          });
          if (active !== job || controller.signal.aborted) return;
          if (!res.ok) {
            if (res.status === 503 || res.status === 429) retryAfter = Date.now() + 10000;
            return;
          }
          const data = await res.json();
          if (!rhythms.includes(data?.rhythm) || !touches.includes(data.touch)) return;
          plan = Object.freeze({rhythm: data.rhythm, touch: data.touch});
          if (cache.size >= 64) cache.delete(cache.keys().next().value);
          cache.set(body, {plan, until: Date.now() + 300000});
        } catch {
          // Offline, timed-out and canceled selections keep the local arrangement.
        } finally {
          clearTimeout(timeout);
          if (!plan && active === job) active = null;
        }
        if (plan) deliver(plan);
      }, 280);
    }
    return job.cancel;
  }

  window.beatDecisions = {recommend};
})();
