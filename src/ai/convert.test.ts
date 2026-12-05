// Exercises the boundary between tool JSON and project operations, including their different units.
import { describe, expect, it } from 'vite-plus/test';
import { convertOp } from './convert.ts';

function convert(input: unknown, tempoBpm = 120) {
  return convertOp(input, tempoBpm);
}

describe('convertOp', () => {
  it('converts loop quarters and preserves partial project edits', () => {
    expect(convert({ op: 'setProject', loop: { start: 1 / 3 } })).toStrictEqual({
      op: 'setProject',
      loop: { start: 320 },
    });
    const settings = { tempoBpm: 108, bars: 16, meter: { numerator: 6, denominator: 8 } };
    expect(
      convert({ op: 'setProject', ...settings, loop: { enabled: true, length: 1.5 } }),
    ).toStrictEqual({ op: 'setProject', ...settings, loop: { enabled: true, length: 1440 } });
  });

  it('distinguishes region and note starts, written notes, and playing offsets', () => {
    const note = {
      pitch: 'Bb2',
      spelling: 'Bb2',
      start: 1.25,
      length: 0.5,
      velocity: 73,
      startOffset: -0.02,
      lengthOffset: 0.005,
    };
    const input = { op: 'addNoteRegion', track: 't1', start: 8, length: 4, notes: [note] };
    const original = structuredClone(input);
    expect(convert(input)).toStrictEqual({
      ...input,
      start: 7680,
      length: 3840,
      notes: [{ ...note, pitch: 46, start: 1200, length: 480, startOffset: -19, lengthOffset: 5 }],
    });
    expect(input).toStrictEqual(original);
    expect(
      convert({ op: 'addNotes', region: 'r1', notes: [{ pitch: 60, start: 0, length: 1 }] }),
    ).toStrictEqual({
      op: 'addNotes',
      region: 'r1',
      notes: [{ pitch: 60, start: 0, length: 960 }],
    });
    expect(
      convert({
        op: 'setNotes',
        region: 'r1',
        notes: [{ id: 'n1', lengthOffset: -0.25, spelling: null }],
      }),
    ).toStrictEqual({
      op: 'setNotes',
      region: 'r1',
      notes: [{ id: 'n1', lengthOffset: -240, spelling: null }],
    });
  });

  it('converts controller timestamps in both performance operations', () => {
    const performance = { region: 'r2', controllers: [{ at: 0.75, controller: 64, value: 127 }] };
    const controllers = [{ at: 720, controller: 64, value: 127 }];
    expect(convert({ op: 'setControllers', ...performance })).toStrictEqual({
      op: 'setControllers',
      region: 'r2',
      controllers,
    });
    expect(
      convert({
        op: 'replaceNotes',
        ...performance,
        notes: [{ pitch: 'F#3', start: 0.25, length: 2 }],
      }),
    ).toStrictEqual({
      op: 'replaceNotes',
      region: 'r2',
      controllers,
      notes: [{ pitch: 54, start: 240, length: 1920 }],
    });
  });

  it.each([
    { tempoBpm: 120, secondsPerQuarter: 0.5 },
    { tempoBpm: 80, secondsPerQuarter: 0.75 },
  ])(
    'converts audio quarters into seconds at $tempoBpm BPM without tick rounding',
    ({ tempoBpm, secondsPerQuarter }) => {
      const fraction = 1 / 4096;
      const duration = 4 + fraction;
      const input = {
        op: 'addAudioRegion',
        track: 't2',
        audio: { file: 'audio/rain.wav', durationSec: duration },
        offsetSec: fraction,
        gainDb: -5,
        start: 0.125,
        length: 2,
      };
      expect(convert(input, tempoBpm)).toStrictEqual({
        ...input,
        audio: { file: 'audio/rain.wav', durationSec: duration * secondsPerQuarter },
        offsetSec: fraction * secondsPerQuarter,
        start: 120,
        length: 1920,
      });
      const move = {
        op: 'setRegion',
        region: 'r1',
        track: 't1',
        start: 3,
        length: 0.5,
        offsetSec: 1.5 + fraction,
        gainDb: -2,
      };
      expect(convert(move, tempoBpm)).toStrictEqual({
        ...move,
        start: 2880,
        length: 480,
        offsetSec: (1.5 + fraction) * secondsPerQuarter,
      });
    },
  );

  it('converts automation timestamps while preserving the target and interpolation', () => {
    const targets = [
      { kind: 'param', slot: 's1', param: 'cutoff' },
      { kind: 'controller', controller: 1 },
      { kind: 'volume' },
      { kind: 'pan' },
    ];
    for (const target of targets) {
      const line = { op: 'setLine', track: 't1', target };
      expect(convert({ ...line, points: [{ at: 0.5, value: 0, shape: 'step' }] })).toStrictEqual({
        ...line,
        points: [{ at: 480, value: 0, shape: 'step' }],
      });
    }
  });

  it('keeps control values and normalized skill curves in their original units', () => {
    const values = {
      start: 0.25,
      density: [4, 1],
      grid: [[true, false]],
      shape: 'round',
      swing: true,
    };
    const input = {
      op: 'placeSkill',
      track: 't1',
      skill: 'rhythm',
      seed: 17,
      material: ['r3'],
      values,
      start: 0.25,
      length: 3,
    };
    expect(convert(input)).toStrictEqual({ ...input, start: 240, length: 2880 });
    const edit = {
      op: 'setSkill',
      region: 'r5',
      values,
      curves: { density: [{ at: 0.5, value: 7 }], swing: null },
    };
    expect(convert(edit)).toStrictEqual(edit);
  });

  it('passes through track, plugin, region and skill operations that use native units', () => {
    const plugin = { format: 'VST3', uid: 'example', name: 'Piano', vendor: 'Example' };
    const ops = [
      { op: 'addTrack', name: 'Keys', index: 0 },
      { op: 'setTrack', track: 't1', volumeDb: -3, pan: 0.25, mute: false, solo: true },
      { op: 'removeTrack', track: 't1' },
      { op: 'setInstrument', track: 't1', plugin },
      { op: 'setInstrument', track: 't1', plugin: null },
      { op: 'addEffect', track: 't1', plugin, index: 1 },
      { op: 'removeEffect', track: 't1', slot: 's2' },
      {
        op: 'setPlugin',
        track: 't1',
        slot: 's1',
        state: 'AA==',
        params: { start: 0.1 },
        bypass: false,
      },
      { op: 'removeNotes', region: 'r1', notes: ['n3'] },
      { op: 'removeRegion', region: 'r1' },
      { op: 'detachSkill', region: 'r4' },
      { op: 'relinkSkill', region: 'r4' },
    ];
    for (const op of ops) expect(convert(op)).toStrictEqual(op);
  });

  it.each([
    [null, /object|operation/i],
    [{ op: 'mystery' }, /mystery|unknown|operation/i],
    [{ op: 'removeRegion' }, /region/i],
    [{ op: 'addTrack', indeex: 1 }, /indeex/i],
    [{ op: 'setProject', loop: { enabled: true, repeat: 3 } }, /repeat/i],
    [{ op: 'addNotes', region: 'r1', notes: [{ pitch: 'H4', start: 0, length: 1 }] }, /pitch/i],
    [{ op: 'setNotes', region: 'r1', notes: [{ velocity: 40 }] }, /id/i],
    [{ op: 'setProject', loop: { length: 'two' } }, /length/i],
    [{ op: 'setRegion', region: 'r1', start: Infinity }, /start/i],
    [{ op: 'setInstrument', track: 't1', plugin: { format: 'AU', name: 'Keys' } }, /uid/i],
    [{ op: 'setLine', track: 't1', target: { kind: 'param', slot: 's2' }, points: [] }, /param/i],
    [{ op: 'setSkill', region: 'r1', curves: { density: [{ at: 'half', value: 2 }] } }, /at/i],
    [{ op: 'setSkill', region: 'r1', curves: { density: [{ at: 1.1, value: 2 }] } }, /at/i],
    [{ op: 'setSkill', region: 'r1', values: { density: { amount: 42 } } }, /density/i],
    [{ op: 'setSkill', region: 'r1', values: { grid: [[0, 1]] } }, /grid/i],
  ] as const)('identifies malformed input %#', (input, expected) => {
    expect(() => convert(input)).toThrow(expected);
  });
});
