(() => {
  'use strict';

  let session = null;

  function disconnect() {
    if (!session) return;
    const { access, sync, ports } = session;
    session = null;
    if (access) access.removeEventListener('statechange', sync);
    for (const port of ports) {
      port.onmidimessage = null;
      port.close().catch(() => {});
    }
    ports.clear();
  }

  function connect() {
    if (session) return session.ready;
    if (!navigator.requestMIDIAccess) {
      return Promise.reject(new Error('Web MIDI input is unavailable in this browser.'));
    }
    const current = { access: null, ports: new Set() };
    session = current;
    const receive = event => {
      if (session === current) window.beatDrums.send(event.data);
    };
    current.sync = () => {
      if (session !== current) return;
      const inputs = new Set([...current.access.inputs.values()].filter(port => port.state === 'connected'));
      for (const port of current.ports) {
        // Keep the handle: Web MIDI can reopen a pending port when it is plugged
        // back in. Disconnect must also close the ports missing from inputs.
        if (!inputs.has(port) && port.onmidimessage === receive) {
          port.onmidimessage = null;
        }
      }
      for (const port of inputs) {
        if (port.onmidimessage === receive) continue;
        current.ports.add(port);
        port.onmidimessage = receive;
      }
    };
    current.ready = (async () => {
      try {
        const [, access] = await Promise.all([
          window.beatDrums.enableAudio(),
          navigator.requestMIDIAccess({ sysex: false })
        ]);
        if (session !== current) throw new DOMException('Disconnected', 'AbortError');
        current.access = access;
        current.sync();
        access.addEventListener('statechange', current.sync);
        return access;
      } catch (error) {
        if (session === current) disconnect();
        throw error;
      }
    })();
    return current.ready;
  }

  window.beatMidiInput = { connect, disconnect };
})();
