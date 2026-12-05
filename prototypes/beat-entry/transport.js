(() => {
  'use strict';

  // Four sixteenth notes per beat, at 120 BPM.
  const stepDuration = 60 / 120 / 4;
  const lookahead = 0.09;
  let playing = null;

  function cancelVoices(session, fromTime) {
    for (const [source, time] of session.voices) {
      if (time >= fromTime) {
        source.stop();
        session.voices.delete(source);
      }
    }
  }

  function stop(owner) {
    const current = playing;
    if (!current || (owner !== undefined && owner !== current.owner)) return;
    playing = null;
    clearInterval(current.timer);
    cancelVoices(current, -Infinity);
    current.onStop?.();
  }

  function indexEvents(events, length) {
    const steps = Array.from({ length }, () => []);
    for (const event of events) {
      if (Number.isInteger(event.step) && steps[event.step]) steps[event.step].push(event);
    }
    return steps;
  }

  function tick(session) {
    if (session !== playing || !session.clock) return;
    const now = session.clock.currentTime;
    const position = (now - session.startTime) / stepDuration;
    // Background tabs may miss timer ticks. Resume on the grid instead of playing a backlog.
    session.next = Math.max(session.next, Math.ceil(position - 0.12));
    while (session.startTime + session.next * stepDuration < now + lookahead) {
      const time = session.startTime + session.next * stepDuration;
      const notes = session.steps[session.next % session.steps.length];
      for (const { note, velocity } of notes) {
        const source = window.beatDrums.schedule(note, velocity, time);
        if (!source) continue;
        session.voices.set(source, time);
        source.addEventListener('ended', () => session.voices.delete(source), { once: true });
      }
      session.next++;
    }
    session.onPlayhead?.(Math.max(0, position) % session.steps.length);
  }

  async function play(owner, events, length, onPlayhead, onStop) {
    stop();
    if (!Number.isInteger(length) || length < 1) throw new RangeError('Invalid loop length');
    const session = { owner, onPlayhead, onStop, steps: indexEvents(events, length),
      next: 0, voices: new Map(), clock: null, timer: null };
    playing = session;
    try {
      const clock = await window.beatDrums.enableAudio();
      if (session !== playing) return;
      session.clock = clock;
      session.startTime = clock.currentTime + 0.025;
      tick(session);
      session.timer = setInterval(() => tick(session), 20);
    } catch (error) {
      if (playing === session) stop();
      throw error;
    }
  }

  function update(owner, events, length) {
    const session = playing;
    if (session?.owner !== owner) return;
    session.steps = indexEvents(events, length);
    if (!session.clock) return;
    const cutoff = session.clock.currentTime + 0.005;
    cancelVoices(session, cutoff);
    session.next = Math.max(0, Math.ceil((cutoff - session.startTime) / stepDuration));
    tick(session);
  }

  window.beatTransport = { play, stop, update, isPlaying: owner => playing?.owner === owner };
  window.addEventListener('pagehide', () => stop());
})();
