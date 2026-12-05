(() => {
  'use strict';

  const icons = {
    range: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
    pencil: 'm4 16 11-11a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1 1-5zm9-9 4 4',
    regenerate: 'M4 10a8 8 0 0 1 14-4l2 3m0-5v5h-5m5 5a8 8 0 0 1-14 4l-2-3m0 5v-5h5',
    midi: 'M20 11a8 8 0 1 0-16 0v3l4 5h8l4-5v-3zM7.5 10v.5m2-3v.5m5-.5V8m2 2v.5M12 14v.5',
    play: 'm7 4 12 8-12 8z',
    stop: 'M6 6h12v12H6z',
  };
  function icon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(svg.namespaceURI, 'path');
    shape.setAttribute('d', path);
    svg.append(shape);
    return svg;
  }
  function div(className) {
    const node = document.createElement('div');
    node.className = className;
    return node;
  }

  function setupInpaint(container, { onRegenerate, onChangeNote, onDivisionChange, transport }) {
    const lanes = window.beatKit;
    const nameFor = lane => window.beatLocalKit?.nameFor(lane) || lane.name;
    const owner = 'inpaint';
    const tools = div('inpaint-tools');
    function tool(name, label) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'inpaint-' + name;
      button.setAttribute('aria-label', label);
      button.append(icon(icons[name]));
      tools.append(button);
      return button;
    }
    const range = tool('range', 'Select range');
    const pencil = tool('pencil', 'Add or remove notes');
    const regenerate = tool('regenerate', 'Regenerate selection');
    if (typeof navigator.requestMIDIAccess === 'function' && window.beatMidiInput) {
      const connectLabel = 'Connect MIDI input';
      const midi = tool('midi', connectLabel);
      midi.setAttribute('aria-pressed', 'false');
      midi.addEventListener('click', async () => {
        if (midi.disabled) return;
        if (midi.getAttribute('aria-pressed') === 'true') {
          window.beatMidiInput.disconnect();
          midi.setAttribute('aria-pressed', 'false');
          midi.setAttribute('aria-label', connectLabel);
          midi.removeAttribute('title');
          return;
        }
        midi.disabled = true;
        midi.setAttribute('aria-busy', 'true');
        midi.setAttribute('aria-label', 'Connecting MIDI input');
        try {
          await window.beatMidiInput.connect();
          midi.setAttribute('aria-pressed', 'true');
          midi.setAttribute('aria-label', 'Disconnect MIDI input');
          midi.removeAttribute('title');
        } catch (error) {
          const denied = error.name === 'NotAllowedError' || error.name === 'SecurityError';
          midi.title = denied ? 'MIDI input permission denied. Retry' : 'Could not connect MIDI input. Retry';
          midi.setAttribute('aria-label', midi.title);
        } finally {
          midi.disabled = false;
          midi.removeAttribute('aria-busy');
        }
      });
    }
    const resolution = document.createElement('select');
    resolution.className = 'inpaint-division';
    resolution.setAttribute('aria-label', 'Edit grid resolution');
    for (const size of [8, 16, 32]) resolution.add(new Option('1/' + size, String(size)));
    tools.append(resolution);
    const play = tool('play', 'Play region');
    const sampleStatus = document.createElement('p');
    sampleStatus.className = 'inpaint-sample-status';
    sampleStatus.setAttribute('role', 'status');
    sampleStatus.hidden = true;
    const panel = div('inpaint-panel');
    const labels = div('inpaint-lanes');
    for (const lane of lanes) {
      const key = document.createElement('button');
      key.type = 'button';
      key.className = 'inpaint-lane-key';
      key.dataset.note = lane.note;
      const sampleLabel = () => 'Replace ' + nameFor(lane) + ' sample';
      function nameKey() {
        key.textContent = nameFor(lane);
        key.title = sampleLabel();
        key.setAttribute('aria-label', key.title);
      }
      nameKey();
      window.addEventListener('beat-entry:kit-loaded', nameKey);
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'audio/*,.wav';
      file.hidden = true;
      file.dataset.sampleNote = lane.note;
      key.addEventListener('click', () => file.click());
      let selection = 0;
      file.addEventListener('change', async () => {
        const selected = file.files[0];
        file.value = '';
        if (!selected) return;
        const attempt = ++selection;
        try {
          const changed = await window.beatDrums.setSample(lane.note, selected);
          if (attempt !== selection || !changed) return;
          key.setAttribute('aria-label', sampleLabel());
          if (sampleStatus.dataset.note === String(lane.note)) sampleStatus.hidden = true;
        } catch {
          if (attempt !== selection) return;
          key.setAttribute('aria-label', sampleLabel() + ' (could not load, retry)');
          sampleStatus.dataset.note = lane.note;
          sampleStatus.textContent = 'Could not read the ' + nameFor(lane) + ' sample. Choose another audio file.';
          sampleStatus.hidden = false;
        }
      });
      labels.append(key, file);
    }
    const viewport = div('inpaint-viewport');
    const grid = div('inpaint-grid');
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-label', 'Drum notes');
    grid.setAttribute('aria-description', 'Use arrow keys to move, Shift and arrows to select, and Enter or Space to edit.');
    grid.setAttribute('aria-multiselectable', 'true');
    const selectionBox = div('inpaint-selection');
    const head = div('inpaint-playhead');
    selectionBox.setAttribute('aria-hidden', 'true');
    head.setAttribute('aria-hidden', 'true');
    selectionBox.hidden = head.hidden = true;
    viewport.append(grid);
    panel.append(labels, viewport);
    panel.style.setProperty('--lane-count', lanes.length);
    container.classList.add('inpaint');
    container.append(tools, sampleStatus, panel);
    container.hidden = true;

    let region = null;
    let steps = 0;
    let division = 16;
    let cells = [];
    let focus = { row: 0, step: 0 };
    let anchor = null;
    let extent = null;
    let mode = 'range';
    let drag = null;
    let frame = 0;
    let session = 0;
    let playing = false;

    function cell(point) {
      return cells[point.row * steps + point.step];
    }
    function focusCell(point, scroll) {
      cell(focus).tabIndex = -1;
      focus = point;
      const next = cell(point);
      next.tabIndex = 0;
      next.focus({ preventScroll: true });
      if (scroll) next.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    }
    function bounds() {
      if (!anchor || !extent) return null;
      return {
        start: Math.min(anchor.step, extent.step),
        end: Math.max(anchor.step, extent.step) + 1,
        top: Math.min(anchor.row, extent.row),
        bottom: Math.max(anchor.row, extent.row) + 1,
      };
    }
    function drawSelection() {
      const b = bounds();
      selectionBox.hidden = !b;
      regenerate.disabled = !b;
      if (b) {
        selectionBox.style.left = 100 * b.start / steps + '%';
        selectionBox.style.width = 100 * (b.end - b.start) / steps + '%';
        selectionBox.style.top = 100 * b.top / lanes.length + '%';
        selectionBox.style.height = 100 * (b.bottom - b.top) / lanes.length + '%';
      }
      for (let row = 0; row < lanes.length; row++) {
        for (let step = 0; step < steps; step++) {
          cell({ row, step }).setAttribute('aria-selected', String(Boolean(b && row >= b.top
            && row < b.bottom && step >= b.start && step < b.end)));
        }
      }
    }
    function endDrag() {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!drag) return;
      const id = drag.id;
      drag = null;
      if (grid.hasPointerCapture(id)) grid.releasePointerCapture(id);
    }
    function setMode(next) {
      endDrag();
      mode = next;
      grid.classList.toggle('pencil-mode', mode === 'pencil');
      pencil.setAttribute('aria-pressed', String(mode === 'pencil'));
      range.setAttribute('aria-pressed', String(mode === 'range'));
      anchor = extent = null;
      drawSelection();
    }
    function buildGrid() {
      cells = [];
      grid.replaceChildren();
      grid.style.setProperty('--steps', steps);
      grid.dataset.division = division;
      for (const [row, lane] of lanes.entries()) {
        const strip = div('inpaint-row');
        strip.setAttribute('role', 'row');
        strip.setAttribute('aria-label', nameFor(lane));
        for (let step = 0; step < steps; step++) {
          const button = document.createElement('button');
          button.className = 'inpaint-cell';
          button.type = 'button';
          button.setAttribute('role', 'gridcell');
          button.dataset.column = step;
          button.dataset.step = step * 16 / division;
          if ((step + 1) % division === 0) button.classList.add('bar-end');
          else if ((step + 1) % (division / 4) === 0) button.classList.add('beat-end');
          button.dataset.note = lane.note;
          button.dataset.row = row;
          button.tabIndex = step === focus.step && row === focus.row ? 0 : -1;
          cells.push(button);
          strip.append(button);
        }
        grid.append(strip);
      }
      grid.append(selectionBox, head);
    }
    // Round expressive timing to the closest 32nd for display and pencilling.
    // A late note at the end of a bar remains in that bar's final cell.
    function editTime(hit) {
      const bar = Math.floor(hit.step / 16) * 16;
      return Math.max(bar, Math.min(bar + 15.5, Math.round(2 * (hit.step + (hit.offset ?? 0))) / 2));
    }
    function nameCell(button) {
      const { column, row } = button.dataset;
      button.setAttribute('aria-label', nameFor(lanes[row]) + ', bar ' + (Math.floor(column / division) + 1)
        + ', step ' + (column % division + 1) + (button.classList.contains('has-note') ? ', on' : ', off')
        + (button.classList.contains('has-substeps') ? ', contains subdivisions' : ''));
    }
    window.addEventListener('beat-entry:kit-loaded', () => {
      for (const [i, strip] of grid.querySelectorAll('.inpaint-row').entries()) {
        strip.setAttribute('aria-label', nameFor(lanes[i]));
      }
      cells.forEach(nameCell);
      sampleStatus.hidden = true;
    });
    function drawNotes() {
      const notes = new Set(), subdivisions = new Set();
      for (const hit of region.events) {
        const time = editTime(hit);
        const column = Math.floor(time * division / 16);
        const key = column + '/' + hit.note;
        (column * 16 / division === time ? notes : subdivisions).add(key);
      }
      for (const button of cells) {
        const { column, note } = button.dataset;
        const key = column + '/' + note;
        const on = notes.has(key);
        button.classList.toggle('has-note', on);
        button.classList.toggle('has-substeps', subdivisions.has(key));
        nameCell(button);
      }
      play.disabled = !region.events.length;
      if (playing) {
        if (play.disabled) stop();
        else transport.update(owner, region.events, region.bars * 16);
      }
    }
    function show(next) {
      const nextDivision = next.gridDivision || 16;
      const total = next.bars * nextDivision;
      if (next !== region || total !== steps || division !== nextDivision) {
        const sameRegion = next === region;
        const restoreFocus = sameRegion && grid.contains(document.activeElement);
        const scrollLeft = sameRegion ? viewport.scrollLeft : 0;
        endDrag();
        if (!sameRegion) stop();
        const scale = nextDivision / division;
        region = next;
        division = nextDivision;
        resolution.value = String(division);
        steps = total;
        const fit = point => ({ row: point.row, step: Math.min(steps - 1, Math.floor(point.step * scale)) });
        focus = sameRegion ? fit(focus) : { row: 0, step: 0 };
        buildGrid();
        if (sameRegion) {
          if (anchor && extent) {
            if (scale !== 1 || Math.min(anchor.step, extent.step) >= steps) anchor = extent = null;
            else { anchor = fit(anchor); extent = fit(extent); }
          }
          drawSelection();
        } else {
          setMode('range');
        }
        viewport.scrollLeft = scrollLeft;
        if (restoreFocus) focusCell(focus, true);
      }
      drawNotes();
      container.hidden = false;
    }

    function pointAt(x, y) {
      const rect = grid.getBoundingClientRect();
      return {
        step: Math.max(0, Math.min(steps - 1, Math.floor((x - rect.left) / rect.width * steps))),
        row: Math.max(0, Math.min(lanes.length - 1, Math.floor((y - rect.top) / rect.height * lanes.length))),
      };
    }
    function moveExtent(point) {
      if (extent && point.step === extent.step && point.row === extent.row) return;
      extent = point;
      drawSelection();
    }
    function scrollAtEdge() {
      frame = 0;
      if (!drag) return;
      const rect = viewport.getBoundingClientRect();
      const edge = Math.min(28, rect.width / 5);
      const speed = drag.x < rect.left + edge ? -8 : drag.x > rect.right - edge ? 8 : 0;
      const previous = viewport.scrollLeft;
      viewport.scrollLeft += speed;
      if (viewport.scrollLeft !== previous) {
        moveExtent(pointAt(drag.x, drag.y));
        frame = requestAnimationFrame(scrollAtEdge);
      }
    }
    grid.addEventListener('pointerdown', event => {
      if (!region || mode !== 'range' || drag || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      anchor = extent = pointAt(event.clientX, event.clientY);
      focusCell(anchor, false);
      drawSelection();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      grid.setPointerCapture(drag.id);
    });
    grid.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      moveExtent(pointAt(drag.x, drag.y));
      if (!frame) frame = requestAnimationFrame(scrollAtEdge);
    });
    grid.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      moveExtent(pointAt(event.clientX, event.clientY));
      focusCell(extent, false);
      endDrag();
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      grid.addEventListener(type, event => { if (drag?.id === event.pointerId) endDrag(); });
    }
    grid.addEventListener('click', event => {
      const button = event.target.closest('.inpaint-cell');
      if (!region || !button || (mode === 'range' && event.detail !== 0)) return;
      const point = { step: Number(button.dataset.column), row: Number(button.dataset.row) };
      focusCell(point, false);
      if (mode === 'pencil') {
        const time = Number(button.dataset.step), note = lanes[point.row].note;
        onChangeNote(time, note, region.events.filter(hit => hit.note === note && editTime(hit) === time));
        drawNotes();
      } else {
        anchor = extent = point;
        drawSelection();
      }
    });
    grid.addEventListener('keydown', event => {
      const deltas = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const delta = deltas[event.key];
      if (!region || !delta) return;
      event.preventDefault();
      const next = {
        step: Math.max(0, Math.min(steps - 1, focus.step + delta[0])),
        row: Math.max(0, Math.min(lanes.length - 1, focus.row + delta[1])),
      };
      if (mode === 'range' && event.shiftKey) {
        if (!extent || extent.row !== focus.row || extent.step !== focus.step) anchor = focus;
        moveExtent(next);
      }
      focusCell(next, true);
    });
    resolution.addEventListener('change', () => {
      if (!region) return;
      const size = Number(resolution.value);
      if (onDivisionChange) onDivisionChange(size);
      else region.gridDivision = size;
      show(region);
    });
    range.addEventListener('click', () => setMode('range'));
    pencil.addEventListener('click', () => setMode('pencil'));
    regenerate.addEventListener('click', () => {
      const b = bounds();
      if (!region || !b) return;
      onRegenerate({ start: b.start * 16 / division, end: b.end * 16 / division, notes: lanes.slice(b.top, b.bottom).map(lane => lane.note) });
      drawNotes();
    });

    function setPlaying(active) {
      playing = active;
      play.setAttribute('aria-label', active ? 'Stop playback' : 'Play region');
      play.setAttribute('aria-pressed', String(active));
      play.replaceChildren(icon(active ? icons.stop : icons.play));
      if (!active) head.hidden = true;
    }
    function stop() {
      session++;
      transport.stop(owner);
      setPlaying(false);
    }
    play.addEventListener('click', async () => {
      if (!region) return;
      if (playing || transport.isPlaying(owner)) {
        stop();
        return;
      }
      const attempt = ++session;
      setPlaying(true);
      try {
        const length = region.bars * 16;
        await transport.play(owner, region.events, length, step => {
          if (attempt !== session) return;
          head.style.left = 100 * (step % length) / length + '%';
          head.hidden = false;
        }, () => { if (attempt === session) setPlaying(false); });
      } catch (error) {
        if (attempt === session) setPlaying(false);
        console.warn('Region playback failed', error);
      }
    });
    setPlaying(false);
    setMode('range');
    return {
      show,
      hide() {
        endDrag();
        stop();
        region = null;
        container.hidden = true;
      },
      stop,
    };
  }
  window.setupInpaint = setupInpaint;
})();
