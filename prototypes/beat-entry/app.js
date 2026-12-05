(() => {
  'use strict';

  if (new URLSearchParams(location.search).get('calibration') === '1') {
    // Keep the bundled kit available if the phone loses its connection after opening the page.
    // A first tap retries any sample that could not be prepared.
    window.beatDrums.prepareKit().catch(() => {});
    window.setupCalibration();
    return;
  }

  const regions = new Map();
  const undoStack = [];
  const editor = document.querySelector('dialog');
  const sketch = editor.querySelector('.editor-panes');
  const palette = editor.querySelector('.color-palette');
  const editButton = editor.querySelector('.edit-toggle');
  const confirm = editor.querySelector('.confirm');
  const songPlay = document.querySelector('.song-play');
  const songHead = document.querySelector('.song-head');
  const transport = window.beatTransport;
  const rhythm = window.beatRhythm;
  let activeSlot = null;
  let editMode = false;
  let redraw = null;

  const brush = setupBrush(palette, editor.querySelector('.image-pane'), sketchChanged, () => {
    const region = current();
    const length = region.marks.length;
    remember(activeSlot, () => { region.marks.length = length; });
  });
  const pad = setupDirectionPad(editor.querySelector('.direction-pane'), directionChanged, () => {
    const region = current();
    const { direction, candidates } = region;
    remember(activeSlot, () => {
      if (region.direction.density === direction.density && region.direction.tension === direction.tension) return false;
      region.direction = direction;
      region.candidates = candidates;
    });
  });
  const previews = setupCandidates(editor.querySelector('.candidate-strip'), { onApply: applyPreview, transport });
  const edit = setupInpaint(editor.querySelector('.inpaint-host'), { onRegenerate: repaint, onChangeNote: toggleNote, transport });
  const examplesButton = editor.querySelector('.performance-examples');
  const importButton = editor.querySelector('.performance-import');
  const midiFile = editor.querySelector('.performance-file');
  const importStatus = editor.querySelector('.performance-status');
  const library = window.beatPerformances;
  const examplesTitle = examplesButton.title;
  let fileKind = 'beat';
  let importNotice = 0;
  const pendingFiles = new Map();

  function libraryChanged() {
    if (editor.open && !editMode && current() && sketchIsConfirmed(current())) updateCandidates();
  }

  function resetImportNotice() {
    importStatus.hidden = true;
    return ++importNotice;
  }

  function showImportError(notice, message) {
    if (notice !== importNotice || !editor.open) return;
    importStatus.textContent = message;
    importStatus.hidden = false;
  }

  examplesButton.addEventListener('click', async () => {
    const notice = resetImportNotice();
    examplesButton.disabled = true;
    examplesButton.setAttribute('aria-busy', 'true');
    try {
      const patterns = await window.loadGrooveExamples();
      const undo = library.checkpoint();
      library.loadPatterns(patterns);
      examplesButton.dataset.loaded = '';
      examplesButton.title = '読み込み済み · Groove MIDI Dataset · Google LLC · CC BY 4.0';
      examplesButton.setAttribute('aria-label', examplesButton.title);
      remember(null, () => {
        undo();
        delete examplesButton.dataset.loaded;
        examplesButton.disabled = false;
        examplesButton.title = examplesTitle;
        examplesButton.setAttribute('aria-label', '実演例を読み込む');
        libraryChanged();
      });
      libraryChanged();
    } catch {
      showImportError(notice, '実演例を取得できませんでした。もう一度試すか、フォルダからMIDIを読み込んでください。');
    } finally {
      examplesButton.removeAttribute('aria-busy');
      examplesButton.disabled = examplesButton.hasAttribute('data-loaded');
    }
  });

  importButton.addEventListener('click', () => {
    fileKind = editMode ? 'fill' : 'beat';
    midiFile.click();
  });
  midiFile.addEventListener('change', async () => {
    const file = midiFile.files[0];
    const kind = fileKind;
    midiFile.value = '';
    if (!file) return;
    const notice = resetImportNotice();
    // A newly selected file with the same name replaces that source in the library.
    pendingFiles.set(file.name, notice);
    try {
      const bytes = await file.arrayBuffer();
      if (pendingFiles.get(file.name) !== notice) return;
      const previous = library.getPatterns();
      const undo = library.checkpoint();
      library.importMidi(bytes, { name: file.name, kind });
      if (library.getPatterns() === previous) return;
      const previouslyLoaded = importButton.hasAttribute('data-loaded');
      importButton.dataset.loaded = '';
      remember(null, () => {
        undo();
        importButton.toggleAttribute('data-loaded', previouslyLoaded);
        libraryChanged();
      });
      libraryChanged();
    } catch {
      showImportError(notice, 'このMIDIを読み込めませんでした。4/4拍子で、対応するドラムの打点を含むファイルを選んでください。');
    } finally {
      if (pendingFiles.get(file.name) === notice) pendingFiles.delete(file.name);
    }
  });

  const ruler = document.querySelector('.ruler');
  for (let slot = 0; slot < 8; slot++) ruler.append(document.createElement('i'));
  const timeline = setupTimeline(document.querySelector('.lane'), regions, {
    transport,
    createRegion(slot) {
      remember(slot, () => regions.delete(slot));
      return { bars: 1, marks: [], direction: { density: 0.5, tension: 0.5 },
        events: [], confirmed: null, mapping: {}, candidates: [], chosen: null, applied: false, paintSeed: 0 };
    },
    openRegion,
    onLengthChange(slot, length) {
      const region = regions.get(slot);
      rememberFields(slot, 'bars', 'events');
      region.events = rhythm.extend(region.events, region.bars, length, region.direction);
      region.bars = length;
      refreshSong();
    }
  });

  function remember(slot, restore) {
    undoStack.push({ slot, restore });
    // Past edits can hold entire decoded samples. Release old references as the session grows.
    if (undoStack.length > 128) undoStack.shift();
  }

  // These fields are replaced on edit. Keeping the prior values also preserves generated velocities and seeds.
  function rememberFields(slot, ...fields) {
    const region = regions.get(slot);
    const before = Object.fromEntries(fields.map(field => [field, region[field]]));
    remember(slot, () => Object.assign(region, before));
  }

  window.addEventListener('beat-entry:sample-replaced', event => {
    if (typeof event.detail?.undo === 'function') remember(null, event.detail.undo);
  });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== 'z'
      || event.ctrlKey === event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (target instanceof Element && (target.isContentEditable || target.closest('input,textarea,select,[role="textbox"]'))) return;

    while (undoStack.length) {
      const { slot, restore } = undoStack.pop();
      if (restore() === false) continue;
      event.preventDefault();
      if (slot !== null) refreshAfterUndo(slot);
      return;
    }
  });

  function refreshAfterUndo(slot) {
    const region = regions.get(slot);
    const focused = document.activeElement?.closest('.lane button,.arr-resize');
    const focusSlot = focused?.dataset.openSlot ?? focused?.dataset.resizeSlot ?? focused?.dataset.playSlot;
    const focusControl = focused?.hasAttribute('data-resize-slot') ? 'resize'
      : focused?.hasAttribute('data-play-slot') ? 'play' : 'open';
    if (!region?.events.length) transport.stop('timeline-' + slot);
    timeline.render();
    refreshSong();

    if (editor.open && activeSlot === slot) {
      if (redraw !== null) cancelAnimationFrame(redraw);
      redraw = null;
      if (!region) {
        brush.close();
        pad.close();
        editor.close();
      } else {
        brush.open(region);
        pad.open(region);
        setMode(editMode && region.applied);
      }
    } else if (!editor.open && focusSlot !== undefined) {
      timeline.focusSlot(focusSlot, focusControl);
    }
  }

  function current() { return regions.get(activeSlot); }
  function sketchIsConfirmed(region) { return region.confirmed?.marks.length === region.marks.length; }

  function refreshConfirm() {
    const region = current();
    const saved = region.confirmed;
    const clean = sketchIsConfirmed(region) && saved.direction.density === region.direction.density
      && saved.direction.tension === region.direction.tension;
    confirm.disabled = !region.marks.length || clean;
    confirm.classList.toggle('confirmed', clean);
    confirm.setAttribute('aria-label', clean ? '決定済み' : '決定');
  }

  function sketchChanged() {
    refreshConfirm();
    previews.hide();
  }

  function directionChanged() {
    refreshConfirm();
    if (redraw !== null || !sketchIsConfirmed(current())) return;
    redraw = requestAnimationFrame(() => {
      redraw = null;
      if (editor.open && !editMode && current() && sketchIsConfirmed(current())) updateCandidates();
    });
  }

  function updateCandidates() {
    const region = current();
    region.candidates = rhythm.generate(region.confirmed.marks, region.direction, region.mapping);
    const chosen = region.chosen;
    const choiceMatches = chosen !== null && sameBar(region.events, region.candidates[chosen]);
    previews.show(region.candidates, choiceMatches ? chosen : null);
  }

  function sameBar(events, candidate) {
    const first = events.filter(event => event.step < 16);
    return first.length === candidate.length && first.every((event, index) => {
      const other = candidate[index];
      return event.note === other.note && event.step === other.step && event.velocity === other.velocity
        && (event.offset ?? 0) === (other.offset ?? 0);
    });
  }

  confirm.addEventListener('click', () => {
    const region = current();
    if (!region || !editor.open || confirm.disabled) return;
    // Unlock from the gesture before notifying synchronous MIDI consumers.
    window.beatDrums.enableAudio().catch(error => console.warn('Drum audio unavailable', error));
    rememberFields(activeSlot, 'confirmed', 'mapping', 'candidates');
    region.confirmed = Object.freeze({
      slot: activeSlot,
      marks: Object.freeze(region.marks.map(mark => Object.freeze({ ...mark }))),
      direction: Object.freeze({ ...region.direction })
    });
    region.mapping = rhythm.infer(region.confirmed.marks);
    refreshConfirm();
    updateCandidates();
    editor.dispatchEvent(new CustomEvent('beat-entry:confirm', { bubbles: true, detail: region.confirmed }));
  });

  function applyPreview(index) {
    const region = current();
    const candidate = region.candidates[index];
    if (!region.applied || region.chosen !== index || !sameBar(region.events, candidate)) {
      rememberFields(activeSlot, 'events', 'chosen', 'applied');
    }
    const firstBar = candidate.map(event => ({ ...event }));
    region.events = [...firstBar, ...region.events.filter(event => event.step >= 16)];
    region.chosen = index;
    region.applied = true;
    timeline.render();
    refreshSong();
    editor.close();
  }

  function finishNoteEdit(region) {
    region.chosen = null;
    timeline.render();
    refreshSong();
    return region;
  }

  function repaint(selection) {
    const region = current();
    rememberFields(activeSlot, 'events', 'chosen', 'paintSeed');
    region.events = rhythm.inpaint(region.events, selection, region.direction, ++region.paintSeed);
    return finishNoteEdit(region);
  }

  function toggleNote(step, note) {
    const region = current();
    const existing = region.events.findIndex(event => event.step === step && event.note === note);
    rememberFields(activeSlot, 'events', 'chosen');
    if (existing >= 0) {
      region.events = region.events.filter(event => event.step !== step || event.note !== note);
    } else {
      region.events = [...region.events, { step, note, velocity: 96 }]
        .sort((left, right) => left.step - right.step || left.note - right.note);
    }
    return finishNoteEdit(region);
  }

  function setMode(editing) {
    const region = current();
    editMode = editing;
    importButton.title = editing ? 'フィルの実演MIDIを読み込む' : 'ビートの実演MIDIを読み込む';
    importButton.setAttribute('aria-label', importButton.title);
    editButton.hidden = !region.applied;
    editButton.setAttribute('aria-pressed', String(editing));
    sketch.hidden = palette.hidden = confirm.hidden = editing;
    if (editing) {
      previews.hide();
      edit.show(region);
    } else {
      edit.hide();
      refreshConfirm();
      if (sketchIsConfirmed(region)) updateCandidates();
      else previews.hide();
    }
  }

  function openRegion(slot) {
    transport.stop();
    resetImportNotice();
    activeSlot = slot;
    const region = current();
    editor.showModal();
    brush.open(region);
    pad.open(region);
    setMode(false);
  }

  editButton.addEventListener('click', () => setMode(!editMode));
  editor.querySelector('.close').addEventListener('click', () => editor.close());
  editor.addEventListener('close', () => {
    // The browser queues close. Another region may already be open when it arrives.
    if (editor.open || activeSlot === null) return;
    if (redraw !== null) cancelAnimationFrame(redraw);
    redraw = null;
    brush.close();
    pad.close();
    previews.hide();
    edit.hide();
    timeline.focusSlot(activeSlot);
    activeSlot = null;
    editMode = false;
  });

  function arrangement() {
    const events = [];
    let length = 0;
    for (const [slot, region] of regions) {
      if (!region.applied) continue;
      length = Math.max(length, (slot + region.bars) * 16);
      for (const event of region.events) events.push({ ...event, step: slot * 16 + event.step });
    }
    return { events, length };
  }
  function refreshSong() {
    const { events, length } = arrangement();
    songPlay.hidden = !events.length;
    if (!transport.isPlaying('arrangement')) return;
    if (events.length) transport.update('arrangement', events, length);
    else transport.stop('arrangement');
  }
  function showSongPlaying(playing) {
    songPlay.setAttribute('aria-pressed', String(playing));
    songPlay.setAttribute('aria-label', playing ? 'タイムラインを停止' : 'タイムラインを再生');
    songHead.hidden = !playing;
  }
  songPlay.addEventListener('click', async () => {
    if (transport.isPlaying('arrangement')) return transport.stop('arrangement');
    const { events, length } = arrangement();
    if (!events.length) return;
    showSongPlaying(true);
    try {
      await transport.play('arrangement', events, length, step => {
        songHead.style.left = (100 * step / 128) + '%';
      }, () => showSongPlaying(false));
    } catch (error) {
      showSongPlaying(false);
      console.warn('Timeline playback failed', error);
    }
  });
})();
