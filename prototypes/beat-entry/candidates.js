(() => {
  'use strict';

  const steps = 16;
  const columns = 32; // One visual cell per thirty-second note.

  function element(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function setupCandidates(container, { onApply, onToggleRight, transport, notes = window.beatKit.map(voice => voice.note) }) {
    const rows = new Map(notes.map((note, row) => [note, row]));
    const cards = [];
    let active = null;
    let session = 0;

    function setPlaying(card, playing) {
      card.root.classList.toggle('playing', playing);
      card.play.setAttribute('aria-pressed', String(playing));
      card.play.setAttribute('aria-label', playing ? card.stopLabel : card.playLabel);
      if (!playing) card.cursor.hidden = true;
    }

    function stop() {
      if (!active) return;
      const card = active;
      active = null;
      session++;
      setPlaying(card, false);
      transport.stop(card.owner);
    }

    async function audition(card) {
      const alreadyPlaying = active === card;
      stop();
      if (alreadyPlaying) return;

      const attempt = ++session;
      active = card;
      setPlaying(card, true);
      function finish() {
        if (attempt !== session) return;
        active = null;
        setPlaying(card, false);
      }
      try {
        await transport.play(card.owner, card.events, steps, step => {
          if (attempt !== session) return;
          card.cursor.hidden = false;
          card.cursor.style.left = (step % steps) * 100 / steps + '%';
        }, finish);
      } catch (error) {
        if (attempt !== session) return;
        finish();
        card.play.setAttribute('aria-label', card.playLabel + ' (playback failed, try again)');
        console.warn('Drum preview playback failed', error);
      }
    }

    function select(selectedIndex) {
      for (const card of cards) {
        const selected = selectedIndex === card.choice;
        card.root.classList.toggle('selected', selected);
        card.apply.setAttribute('aria-pressed', String(selected));
      }
    }

    container.classList.add('candidate-strip');
    container.setAttribute('role', 'group');
    container.setAttribute('aria-label', 'Rhythm candidates');
    container.hidden = true;
    for (let index = 0; index < 3; index++) {
      const name = onToggleRight ? ['Recommendation 1', 'Original', 'Recommendation 2'][index] : 'Candidate ' + (index + 1);
      const root = element('div', 'rhythm-candidate');
      root.setAttribute('role', 'group');
      root.setAttribute('aria-label', name);
      const roll = element('div', 'candidate-roll');
      roll.setAttribute('aria-hidden', 'true');
      roll.style.setProperty('--rows', rows.size);
      roll.style.setProperty('--columns', columns);
      const cells = [];
      for (let i = 0; i < rows.size * columns; i++) {
        const cell = element('i', 'candidate-note');
        roll.append(cell);
        cells.push(cell);
      }
      const cursor = element('span', 'candidate-playhead');
      cursor.hidden = true;
      roll.append(cursor);

      const actions = element('div', 'candidate-actions');
      const play = element('button', 'candidate-play');
      const apply = element('button', 'candidate-apply');
      play.type = apply.type = 'button';
      apply.setAttribute('aria-label', 'Apply ' + name + ' to region');
      apply.setAttribute('aria-pressed', 'false');
      const card = { choice: index, owner: 'candidate-' + index, root, cells, cursor, play, apply,
        playLabel: 'Play ' + name, stopLabel: 'Stop ' + name,
        events: [], velocities: new Uint8Array(cells.length) };
      cards.push(card);
      setPlaying(card, false);
      play.addEventListener('click', () => audition(card));
      apply.addEventListener('click', () => {
        stop();
        select(card.choice);
        onApply(card.choice);
      });
      actions.append(play);
      if (index === 2 && onToggleRight) {
        const toggle = element('button', 'candidate-alternate');
        toggle.type = 'button';
        toggle.setAttribute('aria-label', 'Use third recommendation');
        toggle.hidden = true;
        toggle.addEventListener('click', onToggleRight);
        actions.append(toggle);
        card.toggle = toggle;
      }
      actions.append(apply);
      root.append(roll, actions);
      container.append(root);
    }

    function redraw(card, events) {
      const velocities = new Uint8Array(card.cells.length);
      for (const event of events) {
        const row = rows.get(event.note);
        if (row === undefined || event.step < 0 || event.step >= steps) continue;
        const time = event.step + (event.offset || 0);
        const column = Math.max(0, Math.min(columns - 1, Math.round(time * columns / steps)));
        const i = row * columns + column;
        velocities[i] = Math.max(velocities[i], event.velocity);
      }
      for (let i = 0; i < velocities.length; i++) {
        if (velocities[i] === card.velocities[i] && velocities[i + 1] === card.velocities[i + 1]) continue;
        const velocity = velocities[i];
        const roomForSixteenth = i % columns < columns - 1 && !velocities[i + 1];
        card.cells[i].style.width = roomForSixteenth ? '152%' : '76%';
        card.cells[i].style.opacity = velocity ? 0.32 + 0.68 * velocity / 127 : 0;
      }
      card.velocities = velocities;
      const previous = card.events;
      card.events = events.map(hit => ({ ...hit }));
      if (active === card && (previous.length !== card.events.length || card.events.some((hit, i) => {
        const old = previous[i];
        return hit.step !== old.step || hit.note !== old.note || hit.velocity !== old.velocity
          || (hit.offset || 0) !== (old.offset || 0) || (hit.tone ?? 0.5) !== (old.tone ?? 0.5);
      }))) transport.update(card.owner, card.events, steps);
    }

    return {
      show(patterns, selectedIndex, rightIndex = 2) {
        const right = cards[2];
        if (right.toggle) {
          const alternate = patterns.length > 3 && rightIndex === 3;
          right.choice = alternate ? 3 : 2;
          right.toggle.hidden = patterns.length < 4;
          right.toggle.setAttribute('aria-pressed', String(alternate));
          right.toggle.title = alternate ? 'Return to recommendation 2' : 'Compare recommendation 3';
          const name = 'Recommendation ' + right.choice;
          right.root.setAttribute('aria-label', name);
          right.apply.setAttribute('aria-label', 'Apply ' + name + ' to region');
          right.playLabel = 'Play ' + name;
          right.stopLabel = 'Stop ' + name;
          setPlaying(right, active === right);
        }
        cards.forEach(card => redraw(card, patterns[card.choice]));
        select(selectedIndex);
        container.hidden = false;
      },
      hide() {
        stop();
        container.hidden = true;
      },
      stop
    };
  }

  window.setupCandidates = setupCandidates;
})();
