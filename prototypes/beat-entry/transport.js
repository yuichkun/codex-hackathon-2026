(() => {
  'use strict';

  // Four sixteenth notes per beat, at 120 BPM.
  const stepDuration = 60 / 120 / 4;
  // A half second of cancellable voices keeps the audio clock playing through
  // short main-thread stalls during imports, edits and rendering.
  const lookahead = 0.5;
  let playing = null;

  function cancelVoices(session, fromTime, keep) {
    for (const [key, hit] of session.hits) {
      if (hit.time < fromTime || keep?.(hit)) continue;
      hit.source?.stop();
      session.hits.delete(key);
    }
  }

  function stop(owner) {
    const current = playing;
    if (!current || (owner !== undefined && owner !== current.owner)) return;
    playing = null;
    clearInterval(current.timer);
    current.clock?.removeEventListener('statechange', current.tick);
    cancelVoices(current, -Infinity);
    current.onStop?.();
  }

  function indexEvents(events, length, previous) {
    const steps = Array.from({ length }, () => []);
    let minOffset = 0, maxOffset = 0, pickup = 0;
    for (const event of events) {
      const cell = steps[event.step];
      if (!Number.isInteger(event.step) || !cell) continue;
      const offset = Number.isFinite(event.offset) ? event.offset : 0;
      // A hit at 15.9 belongs to its source bar and is stored as cell 15 + 0.9.
      minOffset = Math.min(minOffset, offset);
      maxOffset = Math.max(maxOffset, offset);
      pickup = Math.min(pickup, event.step + offset);
      cell.push({ note: event.note, velocity: event.velocity, tone: event.tone, offset });
    }
    let nextKey = previous?.nextKey ?? 0;
    for (let step = 0; step < steps.length; step++) {
      const cell = steps[step];
      if (!cell.length) continue;
      if (previous) {
        // Preserve the identity of unchanged flam strokes before matching moved
        // strokes. Removing the first stroke must not rename the second.
        const remaining = previous.steps[step % previous.steps.length].slice();
        for (const sameOffset of [true, false]) {
          for (const hit of cell) {
            if (hit.key !== undefined) continue;
            const index = remaining.findIndex(old => old.note === hit.note && (!sameOffset || old.offset === hit.offset));
            if (index >= 0) hit.key = remaining.splice(index, 1)[0].key;
          }
        }
      }
      for (const hit of cell) {
        if (hit.key === undefined) hit.key = nextKey++;
      }
    }
    return { steps, minOffset, maxOffset, pickup, nextKey };
  }

  function tick(session, previousPattern) {
    if (session !== playing || session.clock?.state !== 'running') return;
    const now = session.clock.currentTime;
    const position = (now - session.startTime) / stepDuration;
    // Inspect neighboring grid cells: a late hit and the next cell's pickup can
    // both fall inside this clock window. Skip a backlog after a suspended tab.
    const from = Math.max(session.until, now - 0.015);
    const until = now + lookahead;
    const { steps, minOffset, maxOffset } = session.pattern;
    const first = Math.max(0, Math.floor((from - session.startTime) / stepDuration
      - Math.max(maxOffset, previousPattern?.maxOffset ?? 0)));
    const last = Math.ceil((until - session.startTime) / stepDuration - Math.min(minOffset, previousPattern?.minOffset ?? 0));
    for (const [key, hit] of session.hits) {
      // Keep played identities through the current loop. The scheduling horizon
      // can be far ahead of an offset edit that crosses the audible playhead.
      if (!hit.source && hit.step < Math.floor(position) - steps.length) session.hits.delete(key);
    }
    for (let step = first; step <= last; step++) {
      for (const event of steps[step % steps.length]) {
        const { note, velocity, offset, tone } = event;
        const key = step + ':' + event.key;
        if (session.hits.has(key)) continue;
        let time = session.startTime + (step + offset) * stepDuration;
        if (time < from && previousPattern) {
          // If an unheard note was moved across the playhead, fire it once at
          // the edit boundary. An already-played note keeps its occurrence key.
          const old = previousPattern.steps[step % previousPattern.steps.length].find(hit => hit.key === event.key);
          if (old && session.startTime + (step + old.offset) * stepDuration >= from) time = from;
        }
        if (time < from || time >= until) continue;
        const source = window.beatDrums.schedule(note, velocity, time, tone);
        if (!source) continue;
        const hit = { source, step, time, event };
        session.hits.set(key, hit);
        source.addEventListener('ended', () => { hit.source = null; }, { once: true });
      }
    }
    session.until = until;
    session.onPlayhead?.(Math.max(0, position) % steps.length);
  }

  async function play(owner, events, length, onPlayhead, onStop) {
    stop();
    if (!Number.isInteger(length) || length < 1) throw new RangeError('Invalid loop length');
    const session = { owner, onPlayhead, onStop, pattern: indexEvents(events, length),
      until: -Infinity, hits: new Map(), clock: null, timer: null };
    playing = session;
    try {
      const clock = await window.beatDrums.enableAudio();
      if (session !== playing) return;
      session.clock = clock;
      session.startTime = clock.currentTime + 0.025 - session.pattern.pickup * stepDuration;
      session.tick = () => tick(session);
      clock.addEventListener('statechange', session.tick);
      tick(session);
      session.timer = setInterval(session.tick, 20);
    } catch (error) {
      if (playing === session) stop();
      throw error;
    }
  }

  function update(owner, events, length) {
    const session = playing;
    if (!session || session.owner !== owner || !Number.isInteger(length) || length < 1) return;
    const previousPattern = session.pattern;
    session.pattern = indexEvents(events, length, previousPattern);
    reschedule(session, hit => session.pattern.steps[hit.step % length].some(event =>
      event.key === hit.event.key && event.offset === hit.event.offset && event.velocity === hit.event.velocity
      && (event.tone ?? 0.5) === (hit.event.tone ?? 0.5)
    ), previousPattern);
  }

  function reschedule(session, keep, previousPattern) {
    if (!session?.clock) return;
    const cutoff = session.clock.currentTime + (session.clock.state === 'running' ? 0.005 : 0);
    cancelVoices(session, cutoff, keep);
    session.until = cutoff;
    tick(session, previousPattern);
  }

  window.beatTransport = { play, stop, update, isPlaying: owner => playing?.owner === owner };
  window.addEventListener('beat-entry:sample-replaced', ({ detail }) => {
    reschedule(playing, hit => hit.event.note !== detail.note);
  });
  window.addEventListener('beat-entry:kit-loaded', () => reschedule(playing));
  window.addEventListener('pagehide', () => stop());
})();
