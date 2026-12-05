// Exercise monitoring and capture with in-memory MIDI ports, including hot-plug
// and a permission request that resolves after the connection closes.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { createMidiInput } from './midi.ts';

class Port extends EventTarget {
  state = 'connected';
  close = vi.fn(async () => {});

  send(...bytes: number[]) {
    this.dispatchEvent(Object.assign(new Event('midimessage'), { data: Uint8Array.from(bytes) }));
  }
}

function fixture() {
  const keyboard = new Port();
  const access = Object.assign(new EventTarget(), { inputs: new Map([['keyboard', keyboard]]) });
  const requestMIDIAccess = vi.fn(async () => access);
  vi.stubGlobal('navigator', { requestMIDIAccess });
  const callbacks = {
    noteOn: vi.fn(),
    noteOff: vi.fn(),
    ticks: vi.fn<() => number | null>().mockReturnValue(null),
    emit: vi.fn(),
  };
  return { keyboard, access, requestMIDIAccess, callbacks, midi: createMidiInput(callbacks) };
}

afterEach(() => vi.unstubAllGlobals());

describe('Web MIDI input', () => {
  it('monitors while armed and records notes, zero-velocity releases and CC with positions', async () => {
    const { keyboard, callbacks, midi } = fixture();
    midi.arm('keys');
    await Promise.resolve();
    keyboard.send(0x91, 64, 96);
    expect(callbacks.noteOn).toHaveBeenCalledWith('keys', 64, 96);
    expect(callbacks.emit).not.toHaveBeenCalled();
    midi.record(true);
    keyboard.send(0x91, 64, 0);
    expect(callbacks.noteOff).toHaveBeenCalledWith('keys', 64);
    expect(callbacks.emit).toHaveBeenCalledWith({
      ev: 'midiIn',
      track: 'keys',
      ticks: null,
      message: { type: 'noteOff', pitch: 64 },
    });
    callbacks.ticks.mockReturnValue(960);
    keyboard.send(0x91, 67, 83);
    keyboard.send(0xb1, 64, 127);
    expect(callbacks.emit).toHaveBeenCalledWith({
      ev: 'midiIn',
      track: 'keys',
      ticks: 960,
      message: { type: 'noteOn', pitch: 67, velocity: 83 },
    });
    expect(callbacks.emit).toHaveBeenCalledWith({
      ev: 'midiIn',
      track: 'keys',
      ticks: 960,
      message: { type: 'controller', controller: 64, value: 127 },
    });
    midi.dispose();
  });

  it('releases held notes when a device disappears or another instrument is armed', async () => {
    const { keyboard, access, callbacks, midi } = fixture();
    midi.arm('lead');
    await Promise.resolve();
    keyboard.send(0x90, 60, 60);
    const pads = new Port();
    access.inputs.set('pads', pads);
    access.dispatchEvent(new Event('statechange'));
    pads.send(0x93, 60, 70);
    pads.send(0x93, 61, 70);
    pads.state = 'disconnected';
    access.dispatchEvent(new Event('statechange'));
    expect(callbacks.noteOff.mock.calls).toEqual([['lead', 61]]);
    midi.arm('bass');
    expect(callbacks.noteOff.mock.calls).toEqual([
      ['lead', 61],
      ['lead', 60],
    ]);
    keyboard.send(0x80, 60, 0);
    keyboard.send(0x90, 48, 80);
    midi.dispose();
    expect(callbacks.noteOff.mock.calls.at(-1)).toEqual(['bass', 48]);
    keyboard.send(0x90, 34, 70);
    expect(callbacks.noteOn).toHaveBeenCalledTimes(4);
  });

  it('supports recording with no armed instrument and ignores non-musical messages', async () => {
    const { keyboard, callbacks, midi } = fixture();
    midi.record(true);
    await Promise.resolve();
    keyboard.send(0xf8);
    keyboard.send(0x90, 71, 83);
    expect(callbacks.noteOn).not.toHaveBeenCalled();
    expect(callbacks.emit.mock.calls).toEqual([
      [
        {
          ev: 'midiIn',
          track: null,
          ticks: null,
          message: { type: 'noteOn', pitch: 71, velocity: 83 },
        },
      ],
    ]);
    midi.record(false);
    keyboard.send(0x90, 72, 85);
    expect(callbacks.emit).toHaveBeenCalledTimes(1);
    midi.dispose();
  });

  it('handles denied permission and a late permission result after disposal', async () => {
    const { keyboard, requestMIDIAccess, callbacks, midi } = fixture();
    requestMIDIAccess.mockRejectedValueOnce(new Error('Denied'));
    midi.arm('lead');
    await Promise.resolve();
    expect(callbacks.emit).toHaveBeenCalledWith({
      ev: 'error',
      message: expect.stringContaining('Denied'),
    });
    midi.arm('lead');
    midi.dispose();
    await Promise.resolve();
    keyboard.send(0x90, 64, 75);
    expect(callbacks.noteOn).not.toHaveBeenCalled();
    expect(requestMIDIAccess).toHaveBeenCalledTimes(2);
  });
});
