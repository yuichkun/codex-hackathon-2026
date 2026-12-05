(() => {
  'use strict';

  // High to low, matching the three rows of the miniature drum roll.
  const rows = new Map([[42, 0], [38, 1], [36, 2]]);
  const steps = 16;

  function element(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  function setupCandidates(container, { onApply, transport }) {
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
        card.play.setAttribute('aria-label', card.playLabel + '（再生できませんでした。再試行）');
        console.warn('Drum preview playback failed', error);
      }
    }

    function select(selectedIndex) {
      for (const card of cards) {
        const selected = selectedIndex === card.index;
        card.root.classList.toggle('selected', selected);
        card.apply.setAttribute('aria-pressed', String(selected));
      }
    }

    container.classList.add('candidate-strip');
    container.setAttribute('role', 'group');
    container.setAttribute('aria-label', 'リズム候補');
    container.hidden = true;
    for (let index = 0; index < 3; index++) {
      const name = '候補' + (index + 1);
      const root = element('div', 'rhythm-candidate');
      root.setAttribute('role', 'group');
      root.setAttribute('aria-label', name);
      const roll = element('div', 'candidate-roll');
      roll.setAttribute('aria-hidden', 'true');
      const cells = [];
      for (let i = 0; i < rows.size * steps; i++) {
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
      apply.setAttribute('aria-label', name + 'をリージョンに反映');
      apply.setAttribute('aria-pressed', 'false');
      const card = { index, owner: 'candidate-' + index, root, cells, cursor, play, apply,
        playLabel: name + 'を試聴', stopLabel: name + 'の試聴を停止',
        events: [], velocities: new Uint8Array(cells.length) };
      cards.push(card);
      setPlaying(card, false);
      play.addEventListener('click', () => audition(card));
      apply.addEventListener('click', () => {
        stop();
        select(index);
        onApply(index);
      });
      actions.append(play, apply);
      root.append(roll, actions);
      container.append(root);
    }

    function redraw(card, events) {
      const velocities = new Uint8Array(card.cells.length);
      for (const event of events) {
        const row = rows.get(event.note);
        if (row === undefined || event.step < 0 || event.step >= steps) continue;
        const i = row * steps + event.step;
        velocities[i] = Math.max(velocities[i], event.velocity);
      }
      for (let i = 0; i < velocities.length; i++) {
        if (velocities[i] === card.velocities[i]) continue;
        const velocity = velocities[i];
        card.cells[i].style.opacity = velocity ? 0.32 + 0.68 * velocity / 127 : 0;
      }
      card.velocities = velocities;
      const previous = card.events;
      card.events = events.map(({ step, note, velocity, offset = 0 }) => ({ step, note, velocity, offset }));
      if (active === card && (previous.length !== card.events.length || card.events.some((hit, i) => {
        const old = previous[i];
        return hit.step !== old.step || hit.note !== old.note || hit.velocity !== old.velocity || hit.offset !== old.offset;
      }))) transport.update(card.owner, card.events, steps);
    }

    return {
      show(patterns, selectedIndex) {
        cards.forEach((card, index) => redraw(card, patterns[index]));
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
