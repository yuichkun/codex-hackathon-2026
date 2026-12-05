// Check grid edits against written boundaries while retaining the performance offsets.
import { describe, expect, it } from 'vite-plus/test';
import type { Note } from '../../../core/schema.ts';
import { displaySpan, movePatches, newNote, resizePatches } from './grid.ts';

const first: Note = {
  id: 'n1',
  start: 80,
  length: 400,
  pitch: 60,
  velocity: 90,
  startOffset: -100,
  lengthOffset: -40,
};
const second: Note = { ...first, id: 'n2', start: 560, length: 240, pitch: 126, spelling: 'F#9' };

describe('piano roll geometry', () => {
  it('reads written and played spans independently, including an early pickup', () => {
    expect(displaySpan(first, 'written')).toEqual({ start: 80, length: 400 });
    expect(displaySpan(first, 'played')).toEqual({ start: -20, length: 360 });
  });

  it('snaps the grabbed note, preserving relative timing and voicing of the selection', () => {
    expect(movePatches([first, second], first, 130, 3, 240, 1920)).toEqual([
      { id: 'n1', start: 240, pitch: 61 },
      { id: 'n2', start: 720, pitch: 127, spelling: null },
    ]);
  });

  it('keeps the entire selection inside the region at both ends', () => {
    const notes = [first, second];
    expect(movePatches(notes, second, -900, 0, 240, 960).map((n) => n.start)).toEqual([0, 480]);
    expect(movePatches(notes, first, 900, 0, 240, 960).map((n) => n.start)).toEqual([240, 720]);
  });

  it('restores off-grid written positions and spelling at the origin', () => {
    expect(movePatches([second], second, 0, 0, 240, 960)).toEqual([
      { id: 'n2', start: 560, pitch: 126, spelling: 'F#9' },
    ]);
  });

  it('snaps the grabbed end to a triplet, moving every selected end by the same delta', () => {
    expect(resizePatches([first, second], first, 140, 320, 1920)).toEqual([
      { id: 'n1', length: 560 },
      { id: 'n2', length: 400 },
    ]);
  });

  it('retains at least one played tick even for a shortened performance', () => {
    const short = { ...second, lengthOffset: -230 };
    expect(resizePatches([first, short], first, -960, 240, 960)).toEqual([
      { id: 'n1', length: 391 },
      { id: 'n2', length: 231 },
    ]);
  });

  it('places a click inside its grid cell, clipping the last partial cell', () => {
    expect(newNote(60, 180, 180, 240, 1000)).toEqual({ pitch: 60, start: 0, length: 240 });
    expect(newNote(60, 1000, 1000, 240, 1000)).toEqual({ pitch: 60, start: 960, length: 40 });
    expect(newNote(60, 960, 960, 240, 960)).toEqual({ pitch: 60, start: 720, length: 240 });
  });

  it('draws in either direction and stops at region bounds', () => {
    expect(newNote(60, 65, 850, 240, 1920)).toEqual({ pitch: 60, start: 0, length: 960 });
    expect(newNote(60, 735, -50, 240, 1920)).toEqual({ pitch: 60, start: 0, length: 720 });
  });
});
