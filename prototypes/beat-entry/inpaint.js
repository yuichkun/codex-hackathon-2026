(() => {
  'use strict';

  const lanes = [
    { note: 42, name: 'ハイハット', icon: 'M3 8l9-3 9 3H3zm0 3h18m-9 0v8m-4 0h8' },
    { note: 38, name: 'スネア', icon: 'M3 8q9-5 18 0v8q-9 5-18 0V8zm0 0q9 5 18 0M6 10l2 7 3-6 3 6 3-7' },
    { note: 36, name: 'キック', icon: 'M20 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0zM6 17l-2 4m14-4 2 4m-8-10 2 5' },
  ];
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

  function setupInpaint(container, { onRegenerate, onChangeNote, transport }) {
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
    const range = tool('range', '範囲を選択');
    const pencil = tool('pencil', 'ノートを追加・削除');
    const regenerate = tool('regenerate', '選択範囲を再生成');
    if (typeof navigator.requestMIDIAccess === 'function' && window.beatMidiInput) {
      const connectLabel = 'MIDI入力を接続';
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
        midi.setAttribute('aria-label', 'MIDI入力に接続中');
        try {
          await window.beatMidiInput.connect();
          midi.setAttribute('aria-pressed', 'true');
          midi.setAttribute('aria-label', 'MIDI入力を切断');
          midi.removeAttribute('title');
        } catch (error) {
          const denied = error.name === 'NotAllowedError' || error.name === 'SecurityError';
          midi.title = denied ? 'MIDI入力の使用が許可されていません。再試行' : 'MIDI入力に接続できませんでした。再試行';
          midi.setAttribute('aria-label', midi.title);
        } finally {
          midi.disabled = false;
          midi.removeAttribute('aria-busy');
        }
      });
    }
    const play = tool('play', 'リージョンを再生');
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
      const label = lane.name + 'のサンプルを差し替え';
      key.setAttribute('aria-label', label);
      key.append(icon(lane.icon));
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
          key.setAttribute('aria-label', label);
          if (sampleStatus.dataset.note === String(lane.note)) sampleStatus.hidden = true;
        } catch {
          if (attempt !== selection) return;
          key.setAttribute('aria-label', label + '（読み込みに失敗。再試行）');
          sampleStatus.dataset.note = lane.note;
          sampleStatus.textContent = lane.name + 'の音声を読み込めませんでした。別の音声ファイルを選んでください。';
          sampleStatus.hidden = false;
        }
      });
      labels.append(key, file);
    }
    const viewport = div('inpaint-viewport');
    const grid = div('inpaint-grid');
    grid.setAttribute('role', 'grid');
    grid.setAttribute('aria-label', 'ドラムのノート');
    grid.setAttribute('aria-description', '矢印キーで移動。範囲選択はShiftと矢印キー。Enterまたはスペースで選択・編集。');
    grid.setAttribute('aria-multiselectable', 'true');
    const selectionBox = div('inpaint-selection');
    const head = div('inpaint-playhead');
    selectionBox.setAttribute('aria-hidden', 'true');
    head.setAttribute('aria-hidden', 'true');
    selectionBox.hidden = head.hidden = true;
    viewport.append(grid);
    panel.append(labels, viewport);
    container.classList.add('inpaint');
    container.append(tools, sampleStatus, panel);
    container.hidden = true;

    let region = null;
    let steps = 0;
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
      for (const [row, lane] of lanes.entries()) {
        const strip = div('inpaint-row');
        strip.setAttribute('role', 'row');
        strip.setAttribute('aria-label', lane.name);
        for (let step = 0; step < steps; step++) {
          const button = document.createElement('button');
          button.className = 'inpaint-cell';
          button.type = 'button';
          button.setAttribute('role', 'gridcell');
          button.dataset.step = step;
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
    function drawNotes() {
      const notes = new Set(region.events.map(event => event.step + '/' + event.note));
      for (const button of cells) {
        const { step, row, note } = button.dataset;
        const on = notes.has(step + '/' + note);
        button.classList.toggle('has-note', on);
        button.setAttribute('aria-label', lanes[row].name + '、' + (Math.floor(step / 16) + 1)
          + '小節目、' + (step % 16 + 1) + 'ステップ、' + (on ? 'あり' : 'なし'));
      }
      play.disabled = notes.size === 0;
      if (playing) {
        if (play.disabled) stop();
        else transport.update(owner, region.events, steps);
      }
    }
    function show(next) {
      const total = next.bars * 16;
      if (next !== region || total !== steps) {
        const sameRegion = next === region;
        const restoreFocus = sameRegion && grid.contains(document.activeElement);
        const scrollLeft = sameRegion ? viewport.scrollLeft : 0;
        endDrag();
        if (!sameRegion) stop();
        region = next;
        steps = total;
        const fit = point => ({ row: point.row, step: Math.min(steps - 1, point.step) });
        focus = sameRegion ? fit(focus) : { row: 0, step: 0 };
        buildGrid();
        if (sameRegion) {
          if (anchor && extent) {
            if (Math.min(anchor.step, extent.step) >= steps) anchor = extent = null;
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
      const point = { step: Number(button.dataset.step), row: Number(button.dataset.row) };
      focusCell(point, false);
      if (mode === 'pencil') {
        onChangeNote(point.step, lanes[point.row].note);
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
    range.addEventListener('click', () => setMode('range'));
    pencil.addEventListener('click', () => setMode('pencil'));
    regenerate.addEventListener('click', () => {
      const b = bounds();
      if (!region || !b) return;
      onRegenerate({ start: b.start, end: b.end, notes: lanes.slice(b.top, b.bottom).map(lane => lane.note) });
      drawNotes();
    });

    function setPlaying(active) {
      playing = active;
      play.setAttribute('aria-label', active ? '再生を停止' : 'リージョンを再生');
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
        await transport.play(owner, region.events, steps, step => {
          if (attempt !== session) return;
          head.style.left = 100 * (step % steps) / steps + '%';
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
