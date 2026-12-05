// Bind the input grid to performed-bar retrieval and the local sample player.
(() => {
  'use strict';

  const kit = window.beatFallbackKit;
  const grooves = window.beatFallbackRetrieval;
  const grid = document.getElementById('steps');
  const results = document.getElementById('results');
  const kitFile = document.getElementById('kit-files');
  const grooveFile = document.getElementById('grooves-file');
  const kitStatus = document.getElementById('kit-status');
  const grooveStatus = document.getElementById('groove-status');
  const download = document.getElementById('load-grooves');

  let hasKit = false;
  let hasGrooves = false;
  let loadingKit = false;
  let loadingGrooves = false;
  let currentKit = 0;
  let currentGrooves = 0;
  let playback = null;

  function stop() {
    const previous = playback;
    if (!previous) return;
    playback = null;
    for (const source of previous.sources) source.stop();
    previous.button.setAttribute('aria-pressed', 'false');
    previous.button.textContent = 'Play';
  }

  async function audition(take, button) {
    const isPlaying = playback?.button === button;
    stop();
    if (isPlaying) return;
    const current = { button, sources: new Set() };
    playback = current;
    button.setAttribute('aria-pressed', 'true');
    button.textContent = 'Stop';
    try {
      const audio = await kit.enableAudio();
      if (playback !== current) return;
      const start = audio.currentTime + 0.04;
      for (const hit of take.events) {
        const source = kit.schedule(hit.sourceNote, hit.velocity, start + hit.seconds);
        if (!source) continue;
        current.sources.add(source);
        source.addEventListener('ended', () => {
          current.sources.delete(source);
          if (playback === current && !current.sources.size) stop();
        }, { once: true });
      }
      if (!current.sources.size) stop();
    } catch (error) {
      if (playback === current) {
        stop();
        kitStatus.textContent = error.message;
      }
    }
  }

  function render() {
    stop();
    results.replaceChildren();
    if (!hasGrooves || loadingGrooves) return;
    const input = Array.from(grid.querySelectorAll('[aria-pressed="true"]'), button => ({
      note: Number(button.dataset.note), step: Number(button.dataset.step), velocity: 96
    }));
    if (!input.length) return;
    for (const take of grooves.nearest(input)) {
      const row = document.createElement('li');
      const button = document.createElement('button');
      const source = document.createElement('small');
      const filename = take.source.split('/').pop();
      const name = filename.replace(/^\d+_/, '').split('_')[0];
      const bar = take.bar + 1;
      const bpm = Math.round(240 / take.durationSeconds);
      source.textContent = take.source.replace(/^groove\//, '') + ' · Bar ' + bar;
      button.type = 'button';
      button.textContent = 'Play';
      button.disabled = !hasKit || loadingKit;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', 'Audition ' + name + ', bar ' + bar);
      button.addEventListener('click', () => audition(take, button));
      const title = document.createElement('strong');
      title.textContent = name + ' · ' + bpm + ' BPM';
      const label = document.createElement('span');
      label.append(title, source);
      row.append(button, label);
      results.append(row);
    }
  }

  grid.addEventListener('click', event => {
    const button = event.target.closest('button[data-step]');
    if (!button) return;
    button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
    render();
  });

  kitFile.addEventListener('change', async () => {
    const file = kitFile.files[0];
    if (!file) return;
    kitFile.value = '';
    const revision = ++currentKit;
    loadingKit = true;
    kitStatus.textContent = 'Loading kit…';
    render();
    try {
      if (await kit.load(file) && revision === currentKit) {
        hasKit = true;
        kitStatus.textContent = 'Notorious Kit ready';
      }
    } catch (error) {
      if (revision === currentKit) kitStatus.textContent = error.message;
    } finally {
      if (revision === currentKit) {
        loadingKit = false;
        render();
      }
    }
  });

  async function loadGrooves(file) {
    const revision = ++currentGrooves;
    loadingGrooves = true;
    download.disabled = true;
    grooveStatus.textContent = 'Loading performances…';
    render();
    try {
      await grooves.load(file);
      if (revision !== currentGrooves) return;
      hasGrooves = true;
      grooveStatus.textContent = 'Groove MIDI ready';
    } catch (error) {
      if (revision === currentGrooves) {
        grooveStatus.textContent = file ? error.message : 'Download failed. Choose the Google MIDI-only ZIP.';
      }
    } finally {
      if (revision === currentGrooves) {
        loadingGrooves = false;
        download.disabled = false;
        render();
      }
    }
  }

  download.addEventListener('click', () => loadGrooves());
  grooveFile.addEventListener('change', () => {
    const file = grooveFile.files[0];
    grooveFile.value = '';
    if (file) loadGrooves(file);
  });
  window.addEventListener('pagehide', stop);
})();
