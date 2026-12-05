(() => {
  'use strict';

  const voices = [
    { note: 36, name: 'キック' },
    { note: 38, name: 'スネア' },
    { note: 42, name: 'ハット' }
  ];

  function label(className, text) {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  window.setupSequenceInput = function setupSequenceInput(surface, { onToggle }) {
    const dialog = surface.closest('dialog');
    dialog.classList.add('sequence-dialog');
    surface.classList.add('sequence-input');
    surface.removeAttribute('tabindex');
    surface.setAttribute('aria-label', 'ドラムのステップ入力');
    surface.setAttribute('aria-description', '矢印キーで移動。スペースまたはEnterでステップのオン・オフを切り替えます。');

    const padPane = dialog.querySelector('.direction-pane');
    padPane.prepend(label('sequence-axis sequence-axis-y', '↑ アグレッシブさ'));
    padPane.append(label('sequence-axis sequence-axis-x', '複雑度 →'));

    const matrix = document.createElement('div');
    matrix.className = 'sequence-matrix';
    surface.replaceChildren(matrix);

    // One set of 48 controls. The narrow layout wraps after beat two.
    for (let beat = 0; beat < 4; beat++) {
      const tick = label('sequence-beat', String(beat + 1));
      tick.style.setProperty('--column', 2 + beat * 4);
      tick.style.setProperty('--small-column', 2 + (beat % 2) * 4);
      tick.style.setProperty('--small-row', beat < 2 ? 1 : 5);
      matrix.append(tick);
    }

    const cells = [];
    let focusIndex = 0;
    for (const [index, { note, name }] of voices.entries()) {
      const row = document.createElement('div');
      row.className = 'sequence-row';
      row.setAttribute('role', 'group');
      row.setAttribute('aria-label', name);
      row.style.setProperty('--row', index + 2);
      row.style.setProperty('--second-row', index + 6);
      row.append(label('sequence-voice', name), label('sequence-voice sequence-second', name));
      for (let step = 0; step < 16; step++) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sequence-cell';
        if (step >= 8) button.classList.add('sequence-second');
        if (step % 4 === 0) button.classList.add('sequence-beat-start');
        button.dataset.note = note;
        button.dataset.step = step;
        button.style.setProperty('--column', step + 2);
        button.style.setProperty('--small-column', step % 8 + 2);
        button.setAttribute('aria-label', name + '、' + (step + 1) + 'ステップ');
        button.setAttribute('aria-pressed', 'false');
        const cellIndex = cells.length;
        button.tabIndex = cellIndex === focusIndex ? 0 : -1;
        button.addEventListener('focus', () => {
          cells[focusIndex].tabIndex = -1;
          focusIndex = cellIndex;
          button.tabIndex = 0;
        });
        // Native button activation covers mouse, tap, Space, and Enter exactly once.
        button.addEventListener('click', () => onToggle(step, note));
        row.append(button);
        cells.push(button);
      }
      matrix.append(row);
    }

    matrix.addEventListener('keydown', event => {
      if (!event.target.classList.contains('sequence-cell') || event.altKey || event.ctrlKey || event.metaKey) return;
      const col = focusIndex % 16;
      const row = Math.floor(focusIndex / 16);
      let next;
      switch (event.key) {
        case 'ArrowLeft': next = row * 16 + Math.max(0, col - 1); break;
        case 'ArrowRight': next = row * 16 + Math.min(15, col + 1); break;
        case 'ArrowUp': next = Math.max(0, row - 1) * 16 + col; break;
        case 'ArrowDown': next = Math.min(voices.length - 1, row + 1) * 16 + col; break;
        case 'Home': next = row * 16; break;
        case 'End': next = row * 16 + 15; break;
        default: return;
      }
      event.preventDefault();
      cells[next].focus();
    });

    return {
      show(events) {
        const active = new Set(events.map(e => e.note + '/' + e.step));
        for (const button of cells) {
          const on = active.has(button.dataset.note + '/' + button.dataset.step);
          button.setAttribute('aria-pressed', String(on));
        }
      }
    };
  };
})();
