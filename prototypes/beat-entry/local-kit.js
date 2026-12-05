(() => {
  'use strict';

  const button = document.querySelector('.kit-import');
  const picker = document.querySelector('.kit-file');
  const status = document.querySelector('.kit-status');
  const storeName = 'kits';
  const activeKey = 'active';
  let names = new Map();
  let choice = 0;

  window.beatLocalKit = { nameFor: voice => names.get(voice.note) || voice.name };
  window.addEventListener('beat-entry:kit-loaded', event => {
    names = new Map(event.detail.names);
    button.dataset.loaded = '';
  });

  function message(text) {
    status.textContent = text;
    status.hidden = !text;
  }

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

  async function restore() {
    let archive;
    try {
      archive = await accessKit('readonly', store => store.get(activeKey));
    } catch {
      message('Could not check for a saved kit. You can still import a Beatmaker kit for this session.');
      return;
    }
    if (!archive) return;
    try {
      await window.beatDrums.setKit(await window.beatmakerKit.read(archive));
    } catch {
      message('Could not restore the saved Beatmaker kit. Import the ZIP again.');
    }
  }

  // Restoring never needs a user gesture. Playback can resume its AudioContext
  // immediately on a tap, then await this promise before sounding the first note.
  window.beatLocalKitReady = restore();
  let imports = window.beatLocalKitReady;
  button.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    const file = picker.files[0];
    picker.value = '';
    if (!file) return;
    const attempt = ++choice;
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
        if (attempt === choice) message(error.message || 'Could not read the kit. Choose a Beatmaker kit ZIP.');
        return;
      }
      if (attempt !== choice) return;
      let applied;
      try {
        applied = await window.beatDrums.setKit(entries);
      } catch {
        if (attempt === choice) message('Could not decode the kit samples. Choose a Beatmaker kit with playable audio files.');
        return;
      }
      if (!applied) return;
      try {
        await accessKit('readwrite', store => store.put(file, activeKey));
      } catch {
        if (attempt === choice) message('Kit loaded for this session. Browser storage could not save it for next time.');
      }
    }).finally(() => {
      if (attempt === choice) button.removeAttribute('aria-busy');
    });
  });
})();
