const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const script = readFileSync(require.resolve('../audio/midi-input.js'), 'utf8');

test('unplugging, turning MIDI off, and reconnecting leaves the device available', async () => {
  const port = {
    state: 'connected',
    connection: 'closed',
    handler: null,
    set onmidimessage(handler) {
      this.handler = handler;
      if (handler && this.state === 'connected') this.connection = 'open';
    },
    get onmidimessage() { return this.handler; },
    async close() { this.connection = 'closed'; }
  };
  const access = new EventTarget();
  access.inputs = new Map([['drum-pad', port]]);
  const received = [];
  const window = { beatDrums: { enableAudio: async () => {}, send: data => received.push(data) } };
  runInNewContext(script, { window, navigator: { requestMIDIAccess: async () => access } });

  function unplug() {
    port.state = 'disconnected';
    if (port.connection === 'open') port.connection = 'pending';
    access.inputs.delete('drum-pad');
    access.dispatchEvent(new Event('statechange'));
  }
  function plugIn() {
    port.state = 'connected';
    // Web MIDI restores a pending connection before sending its statechange event.
    if (port.connection === 'pending') port.connection = 'open';
    access.inputs.set('drum-pad', port);
    access.dispatchEvent(new Event('statechange'));
  }

  await window.beatMidiInput.connect();
  assert.equal(port.connection, 'open');
  unplug();
  plugIn();
  const kitNotes = [36, 38, 39, 42, 45, 46, 50, 51].map(note => Uint8Array.of(0x99, note, 113));
  for (const data of kitNotes) port.onmidimessage?.({ data });
  assert.deepEqual(received, kitNotes);
  unplug();
  window.beatMidiInput.disconnect();
  plugIn();
  assert.equal(port.connection, 'closed', 'switching off must release unplugged devices too');
  assert.equal(port.onmidimessage, null);
});
