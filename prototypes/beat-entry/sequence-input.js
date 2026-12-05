(() => {
  'use strict';

  const divisions = [8, 16, 32];

  function label(className, text) {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  window.setupSequenceInput = function setupSequenceInput(surface, { onToggle, onDivisionChange }) {
    const voices = window.beatKit;
    const dialog = surface.closest('dialog');
    dialog.classList.add('sequence-dialog');
    surface.classList.add('sequence-input');
    surface.removeAttribute('tabindex');
    surface.setAttribute('aria-label', 'Drum sequencer');
    surface.setAttribute('aria-description', 'Use the arrow keys to move. Press Space or Enter to toggle a step.');

    const padPane = dialog.querySelector('.direction-pane');
    for (const [edge, text] of [['left', 'Chill'], ['right', 'Jazz'], ['bottom', 'Acoustic'], ['top', 'Metal']]) {
      padPane.append(label('sequence-axis axis-' + edge, text));
    }

    const divisionLabel = document.createElement('label');
    divisionLabel.className = 'sequence-division-label';
    divisionLabel.append('Grid');
    const selector = document.createElement('select');
    selector.className = 'sequence-division';
    for (const value of divisions) selector.add(new Option('1/' + value, value));
    divisionLabel.append(selector);

    const scroll = document.createElement('div');
    scroll.className = 'sequence-scroll';
    const matrix = document.createElement('div');
    matrix.className = 'sequence-matrix';
    scroll.append(matrix);
    surface.replaceChildren(divisionLabel, scroll);
    let division, focusIndex = 0, events = [];
    let cells = [];

    function setDivision(value) {
      value = Number(value);
      if (!divisions.includes(value) || value === division) return;
      const restoreFocus = matrix.contains(document.activeElement);
      if (division) {
        const row = Math.floor(focusIndex / division);
        const time = (focusIndex % division) / division;
        focusIndex = row * value + Math.min(value - 1, Math.floor(time * value));
      }
      division = value;
      selector.value = String(division);
      surface.dataset.division = division;
      matrix.style.setProperty('--columns', division);
      const content = document.createDocumentFragment();
      cells = [];

      const perBeat = division / 4;
      content.append(label('sequence-corner', ''));
      for (let i = 0; i < division; i++) {
        const number = label('sequence-number', String(i + 1));
        number.style.gridColumn = i + 2;
        if (i % perBeat === 0) number.classList.add('sequence-beat-start');
        content.append(number);
      }
      for (const [rowIndex, { note }] of voices.entries()) {
        const row = document.createElement('div');
        row.className = 'sequence-row';
        row.setAttribute('role', 'group');
        row.style.setProperty('--row', rowIndex + 2);
        row.append(label('sequence-voice', ''));
        for (let i = 0; i < division; i++) {
          const time = i * 16 / division;
          const cell = document.createElement('button');
          cell.type = 'button';
          cell.className = 'sequence-cell';
          if (i % perBeat === 0) cell.classList.add('sequence-beat-start');
          cell.dataset.note = note;
          cell.dataset.step = time;
          cell.style.gridColumn = i + 2;
          cell.setAttribute('aria-pressed', 'false');
          cell.tabIndex = cells.length === focusIndex ? 0 : -1;
          cells.push(cell);
          row.append(cell);
        }
        content.append(row);
      }
      matrix.replaceChildren(content);
      refreshNames();
      draw();
      if (restoreFocus) cells[focusIndex].focus();
    }

    function refreshNames() {
      const perBeat = division / 4;
      const rows = matrix.querySelectorAll('.sequence-row');
      for (const [index, row] of rows.entries()) {
        const voice = voices[index];
        const name = window.beatLocalKit?.nameFor(voice) || voice.name;
        row.setAttribute('aria-label', name);
        const label = row.querySelector('.sequence-voice');
        label.textContent = label.title = name;
        for (const [i, cell] of row.querySelectorAll('.sequence-cell').entries()) {
          cell.setAttribute('aria-label', name + ', beat ' + (1 + Math.floor(i / perBeat)) + ', step ' + (1 + i % perBeat));
        }
      }
    }
    window.addEventListener('beat-entry:kit-loaded', refreshNames);

    function draw() {
      const on = new Set(), substeps = new Set();
      for (const hit of events) {
        const position = (hit.step + (hit.offset || 0)) * division / 16;
        if (!Number.isFinite(position) || position < 0 || position >= division) continue;
        const key = hit.note + '/' + Math.floor(position);
        (Number.isInteger(position) ? on : substeps).add(key);
      }
      for (const [i, cell] of cells.entries()) {
        const key = cell.dataset.note + '/' + (i % division);
        cell.setAttribute('aria-pressed', String(on.has(key)));
        cell.classList.toggle('has-substeps', substeps.has(key));
        if (substeps.has(key)) cell.setAttribute('aria-description', 'Contains hits between grid steps.');
        else cell.removeAttribute('aria-description');
      }
    }

    // Showing the live previews can resize the grid while a cell still has focus.
    // Keep that cell clear of the pinned instrument names and step numbers.
    function revealFocusedCell() {
      const cell = document.activeElement;
      if (!cell?.classList.contains('sequence-cell') || !matrix.contains(cell)) return;
      const track = scroll.getBoundingClientRect();
      const corner = matrix.firstElementChild.getBoundingClientRect();
      const hit = cell.getBoundingClientRect();
      const left = track.left + corner.width, top = track.top + corner.height;
      if (hit.left < left) scroll.scrollLeft += hit.left - left;
      else if (hit.right > track.left + scroll.clientWidth) scroll.scrollLeft += hit.right - track.left - scroll.clientWidth;
      if (hit.top < top) scroll.scrollTop += hit.top - top;
      else if (hit.bottom > track.top + scroll.clientHeight) scroll.scrollTop += hit.bottom - track.top - scroll.clientHeight;
    }
    new ResizeObserver(revealFocusedCell).observe(scroll);

    selector.addEventListener('change', () => {
      setDivision(selector.value);
      onDivisionChange?.(division);
    });
    matrix.addEventListener('focusin', event => {
      const i = cells.indexOf(event.target);
      if (i < 0) return;
      cells[focusIndex].tabIndex = -1;
      focusIndex = i;
      cells[focusIndex].tabIndex = 0;
      revealFocusedCell();
    });
    matrix.addEventListener('click', event => {
      const cell = event.target.closest('.sequence-cell');
      if (cell) onToggle(Number(cell.dataset.step), Number(cell.dataset.note));
    });
    matrix.addEventListener('keydown', event => {
      if (!event.target.classList.contains('sequence-cell') || event.altKey || event.ctrlKey || event.metaKey) return;
      const col = focusIndex % division;
      const row = Math.floor(focusIndex / division);
      let next;
      switch (event.key) {
        case 'ArrowLeft': next = row * division + Math.max(0, col - 1); break;
        case 'ArrowRight': next = row * division + Math.min(division - 1, col + 1); break;
        case 'ArrowUp': next = Math.max(0, row - 1) * division + col; break;
        case 'ArrowDown': next = Math.min(voices.length - 1, row + 1) * division + col; break;
        case 'Home': next = row * division; break;
        case 'End': next = row * division + division - 1; break;
        default: return;
      }
      event.preventDefault();
      cells[next].focus();
    });

    setDivision(16);
    return {
      show(nextEvents, nextDivision = division) {
        events = nextEvents;
        if (Number(nextDivision) !== division && divisions.includes(Number(nextDivision))) setDivision(nextDivision);
        else draw();
      },
      setDivision,
      getResolution: () => division
    };
  };
})();
