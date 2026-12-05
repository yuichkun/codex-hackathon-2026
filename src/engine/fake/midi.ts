// Connect Web MIDI inputs on demand. Monitoring follows the armed instrument;
// recording also forwards the original messages with the current transport position.
import type { EngineEvent } from '../protocol.ts';

type MidiMessage = Extract<EngineEvent, { ev: 'midiIn' }>['message'];

interface MidiCallbacks {
  noteOn(track: string, pitch: number, velocity: number): void;
  noteOff(track: string, pitch: number): void;
  ticks(): number | null;
  emit(event: EngineEvent): void;
}

export function createMidiInput(callbacks: MidiCallbacks) {
  let track: string | null = null;
  let recording = false;
  let disposed = false;
  let requesting = false;
  let access: MIDIAccess | undefined;
  // A pitch can be held by several devices or channels on the same instrument.
  const inputs = new Map<MIDIInput, Set<number>>();
  const heldPitches = new Map<number, number>();

  function capture(message: MidiMessage) {
    if (recording) callbacks.emit({ ev: 'midiIn', track, ticks: callbacks.ticks(), message });
  }

  function release(held: Set<number>, key: number) {
    if (!held.delete(key)) return;
    const pitch = key & 127;
    const remaining = (heldPitches.get(pitch) ?? 1) - 1;
    if (remaining > 0) {
      heldPitches.set(pitch, remaining);
    } else {
      heldPitches.delete(pitch);
      if (track !== null) callbacks.noteOff(track, pitch);
    }
  }

  function releaseKeys(held: Set<number>, channel?: number) {
    for (const key of held) {
      if (channel !== undefined && key >> 7 !== channel) continue;
      release(held, key);
      capture({ type: 'noteOff', pitch: key & 127 });
    }
  }

  function receive(this: MIDIInput, event: MIDIMessageEvent) {
    const held = inputs.get(this);
    const [status, data1, data2] = event.data ?? [];
    if (!held || status === undefined || data1 === undefined || data2 === undefined) return;
    const channel = status & 15;
    const key = (channel << 7) | data1;
    const type = status >> 4;
    if (type === 9 && data2 > 0) {
      if (!held.has(key)) {
        held.add(key);
        heldPitches.set(data1, (heldPitches.get(data1) ?? 0) + 1);
      }
      if (track !== null) callbacks.noteOn(track, data1, data2);
      capture({ type: 'noteOn', pitch: data1, velocity: data2 });
    } else if (type === 8 || (type === 9 && data2 === 0)) {
      release(held, key);
      capture({ type: 'noteOff', pitch: data1 });
    } else if (type === 11) {
      capture({ type: 'controller', controller: data1, value: data2 });
      if (data1 === 120 || data1 === 123) releaseKeys(held, channel);
    }
  }

  function syncInputs() {
    const wanted = new Set<MIDIInput>();
    if (!disposed && (track !== null || recording)) {
      access?.inputs.forEach((input) => {
        if (input.state === 'connected') wanted.add(input);
      });
    }
    for (const [input, held] of inputs) {
      if (wanted.has(input)) continue;
      input.removeEventListener('midimessage', receive);
      releaseKeys(held);
      inputs.delete(input);
      void input.close().catch(() => {
        // A device may already have disappeared. Its local listeners are gone.
      });
    }
    for (const input of wanted) {
      if (inputs.has(input)) continue;
      inputs.set(input, new Set());
      // Registering the first MIDI message listener implicitly opens the input.
      input.addEventListener('midimessage', receive);
    }
  }

  async function connect() {
    if (
      access ||
      requesting ||
      disposed ||
      typeof globalThis.navigator?.requestMIDIAccess !== 'function'
    ) {
      return;
    }
    requesting = true;
    try {
      const midi = await navigator.requestMIDIAccess();
      if (disposed) return;
      access = midi;
      access.addEventListener('statechange', syncInputs);
      syncInputs();
    } catch (error) {
      if (!disposed)
        callbacks.emit({ ev: 'error', message: `MIDI input unavailable: ${String(error)}` });
    } finally {
      requesting = false;
    }
  }

  function update() {
    syncInputs();
    if (track !== null || recording) void connect();
  }

  return {
    arm(next: string | null) {
      if (disposed) return;
      if (track !== next) {
        for (const held of inputs.values()) releaseKeys(held);
        track = next;
      }
      update();
    },
    record(on: boolean) {
      if (disposed) return;
      recording = on;
      update();
    },
    dispose() {
      disposed = true;
      recording = false;
      access?.removeEventListener('statechange', syncInputs);
      syncInputs();
    },
  };
}
