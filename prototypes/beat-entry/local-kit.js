(() => {
  'use strict';

  const button = document.querySelector('.kit-import');
  const picker = document.querySelector('.kit-file');
  const status = document.querySelector('.kit-status');
  const editor = document.querySelector('dialog');
  const timeline = document.querySelector('.timeline');
  const recover = status.querySelector('.kit-recover');
  const instructions = 'To enable sound, choose CPA_BBL_80_Notorious_Kit.zip.';
  const storeName = 'kits';
  const activeKey = 'active';
  let available = false;
  let booting = true;
  let choice = 0;
  let localFetch;

  window.beatLocalKit = { get available() { return available; } };
  window.addEventListener('beat-entry:kit-loaded', () => {
    available = true;
    button.dataset.loaded = '';
    message('');
  });

  // The same recovery control is reachable from the timeline and the modal.
  function placeStatus() {
    if (editor.open) editor.querySelector('.performance-status').after(status);
    else timeline.append(status);
  }
  new MutationObserver(placeStatus).observe(editor, { attributes: true, attributeFilter: ['open'] });
  placeStatus();
  function message(text, choose = false) {
    status.querySelector('span').textContent = text;
    recover.hidden = !choose;
    status.hidden = !text;
  }
  for (const trigger of [button, recover]) trigger.addEventListener('click', () => picker.click());

  // Store the original ZIP so restore follows the same validation and decoding
  // path as the picker. A completed readwrite transaction is the save boundary.
  async function accessKit(mode, operation) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('beat-entry.local-kit', 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => { blocked = true; reject(new Error('Kit storage is busy.')); };
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const request = operation(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error || request.error);
      });
    } finally {
      db.close();
    }
  }

  function localSourceAllowed() {
    const { protocol, hostname } = location;
    if ((protocol === 'http:' || protocol === 'https:') && ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) return true;
    return Boolean(window.__JUCE__?.backend && hostname === 'juce.backend' && (protocol === 'juce:' || protocol === 'https:'));
  }

  async function bootstrap() {
    try {
      const saved = await accessKit('readonly', store => store.get(activeKey));
      if (saved && await window.beatDrums.setKit(await window.beatmakerKit.read(saved))) return;
    } catch {
      // A private profile or an obsolete cached ZIP can still use the local file.
    }
    if (localSourceAllowed() && !choice) {
      localFetch = new AbortController();
      try {
        const response = await fetch('/local-notorious-kit.zip', {
          redirect: 'error', cache: 'no-store', signal: localFetch.signal
        });
        if (response.ok) {
          const entries = await window.beatmakerKit.read(await response.blob());
          if (!choice && await window.beatDrums.setKit(entries)) return;
        }
      } catch {
        // The manual picker remains available if the private file is absent.
      } finally {
        localFetch = null;
      }
    }
    if (!available && !choice) message(instructions, true);
  }

  window.beatLocalKitReady = bootstrap().finally(() => { booting = false; });
  let imports = window.beatLocalKitReady;
  // Keep editing available while the local kit is missing. Only audition and MIDI
  // controls require it, and a click during bootstrap can wait for the first hit.
  document.addEventListener('click', event => {
    if (available || booting || button.hasAttribute('aria-busy') || !(event.target instanceof Element)) return;
    if (!event.target.closest('.song-play,.arr-play,.candidate-play,.inpaint-play,.inpaint-midi,.cal-reference-play')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    message(instructions, true);
    recover.focus({ preventScroll: true });
  }, true);

  picker.addEventListener('change', () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    const attempt = ++choice;
    localFetch?.abort();
    message('');
    button.setAttribute('aria-busy', 'true');
    // Serialize installation and storage. A newer valid choice always finishes
    // last, and an invalid selection leaves the last successful archive intact.
    imports = imports.then(async () => {
      if (attempt !== choice) return;
      message('');
      let entries;
      try {
        entries = await window.beatmakerKit.read(file);
      } catch (error) {
        if (attempt === choice) message((error.message || 'Could not read the kit ZIP.') + ' Choose CPA_BBL_80_Notorious_Kit.zip.', true);
        return;
      }
      if (attempt !== choice) return;
      let applied;
      try {
        applied = await window.beatDrums.setKit(entries);
      } catch {
        if (attempt === choice) message('Could not decode the samples. Choose the original CPA_BBL_80_Notorious_Kit.zip.', true);
        return;
      }
      if (!applied) {
        if (!available && attempt === choice) message(instructions, true);
        return;
      }
      try {
        await accessKit('readwrite', store => store.put(file, activeKey));
      } catch {
        if (attempt === choice) message('Kit loaded for this session. Browser storage could not save it for next time.');
      }
    }).finally(() => {
      if (attempt === choice) button.removeAttribute('aria-busy');
    });
    window.beatLocalKitReady = imports;
  });
})();
