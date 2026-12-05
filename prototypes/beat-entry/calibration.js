(() => {
  'use strict';

  function node(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    if (tag === 'button') el.type = 'button';
    return el;
  }

  window.setupCalibration = function setupCalibration() {
    const { references, listTrials, saveTrial, exportLog } = window.beatCalibrationData;
    const transport = window.beatTransport;
    const dialog = document.querySelector('#beat-entry dialog');
    const panel = dialog.querySelector('.editor-panes');
    const surface = panel.querySelector('.image-pane');
    const directionPane = panel.querySelector('.direction-pane');
    const bar = dialog.querySelector('.editor-bar');
    const palette = bar.querySelector('.color-palette');
    const confirm = bar.querySelector('.confirm');
    const strip = dialog.querySelector('.candidate-strip');
    document.body.classList.add('calibration-route');
    document.title = 'キャリブレーション';
    document.querySelector('.timeline').hidden = true;
    dialog.setAttribute('aria-label', 'キャリブレーション');
    for (const selector of ['.close', '.edit-toggle', '.performance-tools']) bar.querySelector(selector).hidden = true;

    const referenceView = node('section', 'cal-reference');
    const heading = node('div', 'cal-reference-heading');
    const title = node('div', 'cal-reference-title');
    const progress = node('p', 'cal-progress');
    const referenceName = node('h1', 'cal-reference-name');
    referenceName.id = 'cal-reference-name';
    referenceView.setAttribute('aria-labelledby', referenceName.id);
    const play = node('button', 'cal-reference-play');
    const roll = node('div', 'cal-reference-roll');
    title.append(progress, referenceName);
    heading.append(title, play);
    referenceView.append(heading, roll);
    dialog.prepend(referenceView);

    const undo = node('button', 'cal-undo', '↶');
    undo.setAttribute('aria-label', '直前の入力を戻す');
    undo.title = '直前の入力を戻す';
    palette.after(undo);
    directionPane.prepend(node('span', 'cal-axis', '↑ テンション'));
    directionPane.append(node('span', 'cal-axis', '密度 →'));

    const previews = window.setupCandidates(strip, { transport, onApply() {} });
    for (const button of strip.querySelectorAll('.candidate-apply')) button.hidden = true;
    for (const [i, button] of [...strip.querySelectorAll('.candidate-play')].entries()) {
      button.append(node('span', 'cal-candidate-name', '候補 ' + (i + 1)));
    }
    const status = node('p', 'cal-status');
    status.setAttribute('role', 'status');
    status.hidden = true;
    const footer = node('footer', 'cal-footer');
    const archive = node('div', 'cal-archive');
    const count = node('span', 'cal-count');
    const download = node('button', 'cal-export', 'JSON書き出し');
    const next = node('button', 'cal-next', '次のお手本');
    archive.append(count, download);
    footer.append(archive, next);
    dialog.append(status, footer);

    let index = 0, total = 0, historyAvailable = true, saved = false, draft, playhead;
    const history = [];
    const brush = window.setupBrush(palette, surface, refreshControls, rememberInput);
    const pad = window.setupDirectionPad(directionPane, refreshControls, rememberInput);

    function message(text) {
      status.textContent = text;
      status.hidden = !text;
    }

    function refreshControls() {
      confirm.disabled = saved || !draft.marks.length;
      confirm.classList.toggle('confirmed', saved);
      confirm.textContent = saved ? '記録済み' : '決定';
      next.disabled = !saved;
      undo.disabled = saved || !history.length;
      download.disabled = historyAvailable && !total;
      count.textContent = historyAvailable ? '記録 ' + total + ' 件' : '記録 — 件';
    }

    function syncTrialCount() {
      try {
        total = listTrials().length;
        historyAvailable = true;
      } catch {
        historyAvailable = false;
      }
      refreshControls();
    }

    function reflectPlayback(active) {
      play.textContent = active ? '停止' : '再生';
      play.setAttribute('aria-label', active ? 'お手本を停止' : 'お手本を再生');
      play.setAttribute('aria-pressed', String(active));
      if (!active && playhead) playhead.hidden = true;
    }

    function drawRoll(reference) {
      const labels = node('div', 'cal-lane-labels');
      const grid = node('div', 'cal-note-grid');
      const beats = node('div', 'cal-beats');
      beats.setAttribute('aria-hidden', 'true');
      for (let i = 1; i <= 4; i++) beats.append(node('span', '', String(i)));
      labels.append(node('span', 'cal-beat-label', '拍'));
      grid.append(beats);
      for (const [note, label] of [[42, 'ハット'], [38, 'スネア'], [36, 'キック']]) {
        const row = node('div', 'cal-reference-lane');
        const hits = reference.events.filter(event => event.note === note);
        row.setAttribute('role', 'img');
        row.setAttribute('aria-label', label + '、16ステップ中の打点 ' + (hits.map(hit => hit.step + 1).join('、') || 'なし'));
        labels.append(node('span', '', label));
        for (const hit of hits) {
          const mark = node('i', 'cal-reference-note');
          mark.style.left = 100 * (hit.step + (hit.offset || 0)) / 16 + '%';
          mark.style.opacity = 0.28 + 0.72 * hit.velocity / 127;
          row.append(mark);
        }
        grid.append(row);
      }
      playhead = node('i', 'cal-reference-playhead');
      playhead.hidden = true;
      grid.append(playhead);
      roll.replaceChildren(labels, grid);
    }

    function rememberInput() {
      history.push({ length: draft.marks.length, direction: draft.direction });
    }

    function undoInput() {
      if (saved || !history.length) return;
      const previous = history.pop();
      draft.marks.length = previous.length;
      draft.direction = previous.direction;
      brush.open(draft);
      pad.open(draft);
      refreshControls();
    }

    function startReference() {
      transport.stop();
      previews.hide();
      const reference = references[index];
      progress.textContent = 'お手本 ' + (index + 1) + ' / ' + references.length;
      referenceName.textContent = reference.name;
      drawRoll(reference);
      reflectPlayback(false);
      draft = { marks: [], direction: { density: 0.5, tension: 0.5 } };
      saved = false;
      history.length = 0;
      panel.inert = false;
      palette.inert = false;
      brush.open(draft);
      pad.open(draft);
      palette.querySelector('button').click();
      refreshControls();
    }

    play.addEventListener('click', async () => {
      const owner = 'calibration-reference';
      if (transport.isPlaying(owner)) return transport.stop(owner);
      reflectPlayback(true);
      try {
        await transport.play(owner, references[index].events, 16, step => {
          playhead.hidden = false;
          playhead.style.left = 100 * (step % 16) / 16 + '%';
        }, () => reflectPlayback(false));
      } catch {
        reflectPlayback(false);
        message('お手本を再生できませんでした。もう一度お試しください。');
      }
    });

    confirm.addEventListener('click', () => {
      if (saved || !draft.marks.length) return;
      const reference = references[index];
      const mapping = window.beatRhythm.infer(draft.marks);
      const candidates = window.beatRhythm.generate(draft.marks, draft.direction, mapping);
      try {
        saveTrial({ reference, marks: draft.marks, direction: draft.direction, mapping, candidates });
      } catch {
        message('記録を保存できませんでした。入力は残っています。ブラウザの保存設定や空き容量を確認して、もう一度「決定」を押してください。');
        return;
      }
      saved = true;
      brush.close();
      pad.close();
      panel.inert = true;
      palette.inert = true;
      previews.show(candidates, null);
      message('');
      syncTrialCount();
      strip.querySelector('.candidate-play').focus();
    });

    next.addEventListener('click', () => {
      if (!saved) return;
      index = (index + 1) % references.length;
      message('');
      startReference();
      play.focus();
    });
    undo.addEventListener('click', undoInput);
    dialog.addEventListener('keydown', event => {
      if (event.key.toLowerCase() !== 'z' || event.ctrlKey === event.metaKey || event.altKey || event.shiftKey || !history.length || saved) return;
      event.preventDefault();
      undoInput();
    });

    download.addEventListener('click', () => {
      try {
        const blob = new Blob([JSON.stringify(exportLog(), null, 2)], { type: 'application/json' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        link.href = url;
        link.download = 'beat-calibration-' + new Date().toISOString().slice(0, 10) + '.json';
        dialog.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        message('');
      } catch {
        message('記録を書き出せませんでした。ブラウザの保存設定を確認して、もう一度お試しください。');
      }
    });

    try {
      const trials = listTrials();
      total = trials.length;
      const lastId = trials.at(-1)?.reference.id;
      index = (references.findIndex(reference => reference.id === lastId) + 1) % references.length;
    } catch {
      historyAvailable = false;
      message('保存済みの記録を読み出せませんでした。ブラウザの保存設定を確認してください。');
    }
    startReference();
    window.addEventListener('storage', syncTrialCount);
    dialog.show();
  };
})();
