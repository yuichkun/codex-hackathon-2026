(() => {
  'use strict';

  if (new URLSearchParams(location.search).get('calibration') === '1') {
    window.setupCalibration();
    return;
  }

  const regions = new Map();
  const undoStack = [];
  const editor = document.querySelector('dialog');
  const panes = editor.querySelector('.editor-panes');
  editor.querySelector('.color-palette').hidden = true;
  const editButton = editor.querySelector('.edit-toggle');
  const confirm = editor.querySelector('.confirm');
  const songPlay = document.querySelector('.song-play');
  const songHead = document.querySelector('.song-head');
  const transport = window.beatTransport;
  const rhythm = window.beatRhythm;
  let activeSlot = null;
  let editMode = false;
  let request = null;

  const sequence = window.setupSequenceInput(editor.querySelector('.image-pane'), { onToggle: toggleInput, onDivisionChange: changeDivision });
  const directionPane = editor.querySelector('.direction-pane');
  directionPane.dataset.sequenceDirection = 'true';
  const pad = setupDirectionPad(directionPane, directionChanged, () => {
    const region = current();
    const { direction, candidates, recommendation } = region;
    remember(activeSlot, () => {
      if (region.direction.density === direction.density && region.direction.tension === direction.tension) return false;
      region.direction = direction;
      region.candidates = candidates;
      region.recommendation = recommendation;
    });
  });
  const previews = setupCandidates(editor.querySelector('.candidate-strip'), {
    onApply: applyPreview,
    onToggleRight() {
      const region = current();
      if (!region?.candidates[3]) return;
      region.rightIndex = region.rightIndex === 3 ? 2 : 3;
      showCandidates(region);
    },
    transport
  });
  const edit = setupInpaint(editor.querySelector('.inpaint-host'), { onRegenerate: repaint, onChangeNote: toggleNote, onDivisionChange: changeDivision, transport });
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
    if (editor.open && !editMode && current()) updateCandidates();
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
      examplesButton.title = 'Loaded · Groove MIDI Dataset · Google LLC · CC BY 4.0';
      examplesButton.setAttribute('aria-label', examplesButton.title);
      remember(null, () => {
        undo();
        delete examplesButton.dataset.loaded;
        examplesButton.disabled = false;
        examplesButton.title = examplesTitle;
        examplesButton.setAttribute('aria-label', 'Load performed examples');
        libraryChanged();
      });
      libraryChanged();
    } catch {
      showImportError(notice, 'Could not load the examples. Try again or import a MIDI file.');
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
      showImportError(notice, 'Could not read this MIDI file. Choose a 4/4 file with supported drum notes.');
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
      return { bars: 1, gridDivision: 16, recommendation: null, inputEvents: [], direction: { density: 0.5, tension: 0.5 },
        events: [], confirmed: null, candidates: [], chosen: null, rightIndex: 2, applied: false, paintSeed: 0 };
    },
    openRegion,
    onLengthChange(slot, length) {
      const region = regions.get(slot);
      rememberFields(slot, 'bars', 'events');
      region.events = extendRegion(region, length);
      region.bars = length;
      refreshSong();
    }
  });

  function remember(slot, restore) {
    undoStack.push({ slot, restore });
    // Bound the number of retained edit snapshots.
    if (undoStack.length > 128) undoStack.shift();
  }

  // These fields are replaced on edit. Keeping the prior values also preserves generated velocities and seeds.
  function rememberFields(slot, ...fields) {
    const region = regions.get(slot);
    const before = Object.fromEntries(fields.map(field => [field, region[field]]));
    remember(slot, () => Object.assign(region, before));
  }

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
      if (!region) {
        cancelRecommendation();
        pad.close();
        editor.close();
      } else {
        pad.open(region);
        setMode(editMode && region.applied, true);
      }
    } else if (!editor.open && focusSlot !== undefined) {
      timeline.focusSlot(focusSlot, focusControl);
    }
  }

  function current() { return regions.get(activeSlot); }

  function refreshConfirm() {
    const region = current();
    const saved = region.confirmed;
    const clean = !!saved && sameBar(region.inputEvents, saved.inputEvents)
      && saved.direction.density === region.direction.density && saved.direction.tension === region.direction.tension;
    confirm.disabled = !region.inputEvents.length || clean;
    confirm.classList.toggle('confirmed', clean);
    confirm.setAttribute('aria-label', clean ? 'Confirmed' : 'Confirm');
  }

  function changeDivision(division) {
    if (current()) current().gridDivision = division;
  }

  const onset = hit => hit.step + (hit.offset ?? 0);
  const orderNotes = (a, b) => a.step - b.step || a.note - b.note || onset(a) - onset(b);
  function newHit(time, note, velocity = 96) {
    const step = Math.floor(time);
    return time === step ? { step, note, velocity } : { step, note, velocity, offset: time - step };
  }

  function toggleInput(time, note) {
    const region = current();
    if (!editor.open || editMode || !region) return;
    rememberFields(activeSlot, 'inputEvents', 'candidates', 'recommendation');
    const matches = hit => hit.note === note && onset(hit) === time;
    region.inputEvents = region.inputEvents.some(matches)
      ? region.inputEvents.filter(hit => !matches(hit))
      : [...region.inputEvents, newHit(time, note)].sort(orderNotes);
    sequence.show(region.inputEvents, region.gridDivision);
    refreshConfirm();
    updateCandidates();
  }

  function directionChanged() {
    refreshConfirm();
    updateCandidates();
  }

  function cancelRecommendation() {
    if (!request) return;
    const previous = request;
    request = null;
    clearTimeout(previous.timer);
    previous.cancel?.();
  }

  function requestRecommendation(region) {
    if (!region.inputEvents.length || region.recommendation || !window.beatDecisions?.recommend) return;
    const input = region.inputEvents, direction = region.direction;
    const job = {};
    request = job;
    job.timer = setTimeout(() => {
      if (request !== job) return;
      try {
        job.cancel = window.beatDecisions.recommend(input, direction, plan => {
          if (!plan || request !== job || !editor.open || editMode || current() !== region
            || region.inputEvents !== input || region.direction !== direction) return;
          request = null;
          region.recommendation = { input, direction, plan };
          region.candidates = generateCandidates(input, direction, plan);
          showCandidates(region);
        });
      } catch {
        if (request === job) request = null;
      }
    }, 250);
  }

  function generateCandidates(input, direction, plan) {
    const sequence = window.beatSequence;
    const candidates = sequence.generate(input, direction, plan);
    const third = sequence.shortlist(input, direction, plan)[2];
    if (third) {
      const alternate = sequence.audition(input, direction, plan, third.id);
      if (alternate?.length && !candidates.some(candidate => sameBar(candidate, alternate))) candidates.push(alternate);
    }
    return candidates;
  }

  function updateCandidates() {
    cancelRecommendation();
    const region = current();
    if (region.recommendation?.input !== region.inputEvents || region.recommendation?.direction !== region.direction) {
      region.recommendation = null;
    }
    region.candidates = region.inputEvents.length
      ? generateCandidates(region.inputEvents, region.direction, region.recommendation?.plan) : [];
    showCandidates(region);
    requestRecommendation(region);
  }

  function showCandidates(region) {
    if (!region.candidates.length) return previews.hide();
    const chosen = region.chosen;
    const choiceMatches = region.candidates[chosen] && sameBar(region.events, region.candidates[chosen]);
    previews.show(region.candidates, choiceMatches ? chosen : null, region.rightIndex);
  }

  function sameBar(events, candidate) {
    const first = events.filter(event => event.step < 16);
    return first.length === candidate.length && first.every((event, index) => {
      const other = candidate[index];
      return event.note === other.note && event.step === other.step && event.velocity === other.velocity
        && (event.offset ?? 0) === (other.offset ?? 0) && (event.tone ?? .5) === (other.tone ?? .5);
    });
  }

  confirm.addEventListener('click', () => {
    const region = current();
    if (!region || !editor.open || confirm.disabled) return;
    // Unlock from the gesture before notifying synchronous MIDI consumers.
    window.beatDrums.enableAudio().catch(error => console.warn('Drum audio unavailable', error));
    rememberFields(activeSlot, 'confirmed');
    region.confirmed = Object.freeze({
      slot: activeSlot,
      inputEvents: Object.freeze(region.inputEvents.map(hit => Object.freeze({ ...hit }))),
      direction: Object.freeze({ ...region.direction })
    });
    refreshConfirm();
    editor.dispatchEvent(new CustomEvent('beat-entry:confirm', { bubbles: true, detail: region.confirmed }));
  });

  function applyPreview(index) {
    const region = current();
    const candidate = region.candidates[index];
    if (!region.applied || region.chosen !== index || !sameBar(region.events, candidate)) {
      const { events, chosen, applied } = region;
      const rightIndex = chosen === 3 || chosen === 2 ? chosen : region.rightIndex;
      remember(activeSlot, () => Object.assign(region, { events, chosen, applied, rightIndex }));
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

  function extendRegion(region, length) {
    const events = rhythm.extend(region.events, region.bars, length, region.direction);
    if (length <= region.bars) return events;
    // Carry explicit 32nd subdivisions from the last written bar into the
    // continuation without changing the user's existing bars or expressive timing.
    const last = (region.bars - 1) * 16;
    const key = hit => (hit.step % 16) * 128 + hit.note;
    const lastBar = region.events.filter(hit => hit.step >= last);
    // Other TR lanes carry their own subdivisions in rhythm.extend.
    const splitCells = new Set(lastBar.filter(hit => hit.offset === .5 && [36, 38, 42].includes(hit.note)).map(key));
    if (!splitCells.size) return events;
    const splitHits = lastBar.filter(hit => splitCells.has(key(hit)));
    const extended = events.filter(hit => hit.step < last + 16 || !splitCells.has(key(hit)));
    for (let bar = region.bars; bar < length; bar++) {
      for (const hit of splitHits) extended.push({ ...hit, step: bar * 16 + hit.step - last });
    }
    return extended.sort(orderNotes);
  }

  function repaint(selection) {
    const region = current();
    rememberFields(activeSlot, 'events', 'chosen', 'paintSeed');
    const before = region.events;
    const start = Math.floor(selection.start), end = Math.ceil(selection.end);
    const result = rhythm.inpaint(before, { ...selection, start, end }, region.direction, ++region.paintSeed);
    if (start === selection.start && end === selection.end) region.events = result;
    else {
      const covered = e => e.step >= start && e.step < end && selection.notes.includes(e.note)
        && onset(e) >= selection.start && onset(e) < selection.end;
      const changed = result.filter(covered);
      if (!changed.length && !before.some(covered)) {
        const guide = result.find(e => e.step === start && selection.notes.includes(e.note));
        const hit = newHit(selection.start, guide?.note ?? selection.notes[0], guide?.velocity ?? 96);
        if (guide?.tone !== undefined) hit.tone = guide.tone;
        changed.push(hit);
      }
      region.events = before.filter(e => !covered(e)).concat(changed).sort(orderNotes);
    }
    return finishNoteEdit(region);
  }

  function toggleNote(time, note, existing) {
    const region = current();
    rememberFields(activeSlot, 'events', 'chosen');
    const removed = new Set(existing);
    if (removed.size) region.events = region.events.filter(e => !removed.has(e));
    else {
      const hit = newHit(time, note);
      const reference = region.events.find(e => e.note === note) ?? region.events[0];
      if (reference?.tone !== undefined) hit.tone = reference.tone;
      region.events = [...region.events, hit].sort(orderNotes);
    }
    return finishNoteEdit(region);
  }

  function setMode(editing, restoreCandidates = false) {
    const region = current();
    editMode = editing;
    cancelRecommendation();
    importButton.title = editing ? 'Import a performed MIDI fill' : 'Import a performed MIDI beat';
    importButton.setAttribute('aria-label', importButton.title);
    editButton.hidden = !region.applied;
    editButton.setAttribute('aria-pressed', String(editing));
    panes.hidden = confirm.hidden = editing;
    if (editing) {
      previews.hide();
      edit.show(region);
    } else {
      edit.hide();
      sequence.show(region.inputEvents, region.gridDivision);
      refreshConfirm();
      if (restoreCandidates) {
        showCandidates(region);
        requestRecommendation(region);
      } else updateCandidates();
    }
  }

  function openRegion(slot) {
    transport.stop();
    resetImportNotice();
    activeSlot = slot;
    const region = current();
    editor.showModal();
    pad.open(region);
    setMode(false);
  }

  editButton.addEventListener('click', () => setMode(!editMode));
  editor.querySelector('.close').addEventListener('click', () => editor.close());
  editor.addEventListener('close', () => {
    // The browser queues close. Another region may already be open when it arrives.
    if (editor.open || activeSlot === null) return;
    cancelRecommendation();
    pad.close();
    previews.hide();
    edit.hide();
    const focused = document.activeElement;
    if (!focused || focused === document.body || editor.contains(focused)) timeline.focusSlot(activeSlot);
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
    songPlay.setAttribute('aria-label', playing ? 'Stop timeline' : 'Play timeline');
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
