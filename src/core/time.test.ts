import { describe, expect, it } from 'vite-plus/test';
import { PPQ } from './schema.ts';
import {
  barTicks,
  beatTicks,
  formatPosition,
  parsePitch,
  pitchName,
  quartersToTicks,
  secondsToTicks,
  ticksToSeconds,
} from './time.ts';

describe('time', () => {
  it('counts beats and bars in the meter', () => {
    expect(beatTicks({ numerator: 4, denominator: 4 })).toBe(PPQ);
    expect(barTicks({ numerator: 4, denominator: 4 })).toBe(PPQ * 4);
    expect(barTicks({ numerator: 6, denominator: 8 })).toBe(PPQ * 3);
  });

  it('converts between ticks, seconds and quarters', () => {
    expect(ticksToSeconds(PPQ * 2, 120)).toBe(1);
    expect(secondsToTicks(1, 120)).toBe(PPQ * 2);
    expect(quartersToTicks(1.5)).toBe(PPQ * 1.5);
  });

  it('writes a position as bar, beat and ticks', () => {
    expect(formatPosition(0, { numerator: 4, denominator: 4 })).toBe('1.1.0');
    expect(formatPosition(PPQ * 5 + 120, { numerator: 4, denominator: 4 })).toBe('2.2.120');
  });

  it('reads and writes pitch names', () => {
    expect(pitchName(60)).toBe('C4');
    expect(parsePitch('C4')).toBe(60);
    expect(parsePitch('F#3')).toBe(54);
    expect(parsePitch('Bb2')).toBe(46);
    expect(() => parsePitch('H4')).toThrow();
  });
});
