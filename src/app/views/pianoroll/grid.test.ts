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
    expect(movePatches([first, second], first, 130, 3, 240, 1920, 0)).toEqual([
      { id: 'n1', start: 240, pitch: 61 },
      { id: 'n2', start: 720, pitch: 127, spelling: null },
    ]);
  });

  it('keeps the entire selection inside the region at both ends', () => {
    const notes = [first, second];
    expect(movePatches(notes, second, -900, 0, 240, 960, 0).map((n) => n.start)).toEqual([0, 480]);
    expect(movePatches(notes, first, 900, 0, 240, 960, 0).map((n) => n.start)).toEqual([240, 720]);
  });

  it('restores off-grid written positions and spelling at the origin', () => {
    expect(movePatches([second], second, 0, 0, 240, 960, 0)).toEqual([
      { id: 'n2', start: 560, pitch: 126, spelling: 'F#9' },
    ]);
  });

  it('snaps the grabbed end to a triplet, moving every selected end by the same delta', () => {
    expect(resizePatches([first, second], first, 140, 320, 1920, 0)).toEqual([
      { id: 'n1', length: 560 },
      { id: 'n2', length: 400 },
    ]);
  });

  it('retains at least one played tick even for a shortened performance', () => {
    const short = { ...second, lengthOffset: -230 };
    expect(resizePatches([first, short], first, -960, 240, 960, 0)).toEqual([
      { id: 'n1', length: 391 },
      { id: 'n2', length: 231 },
    ]);
  });

  it('places a click inside its grid cell, clipping the last partial cell', () => {
    expect(newNote(60, 180, 180, 240, 1000, 0)).toEqual({ pitch: 60, start: 0, length: 240 });
    expect(newNote(60, 1000, 1000, 240, 1000, 0)).toEqual({ pitch: 60, start: 960, length: 40 });
    expect(newNote(60, 960, 960, 240, 960, 0)).toEqual({ pitch: 60, start: 720, length: 240 });
  });

  it('draws in either direction and stops at region bounds', () => {
    expect(newNote(60, 65, 850, 240, 1920, 0)).toEqual({ pitch: 60, start: 0, length: 960 });
    expect(newNote(60, 735, -50, 240, 1920, 0)).toEqual({ pitch: 60, start: 0, length: 720 });
  });
});

describe('grid alignment for regions starting between divisions', () => {
  it('uses the quarter-note ruler for draw, move and resize in a half-beat pickup', () => {
    const regionStart = 480;
    const length = 3840;
    const secondBeat = 960 - regionStart;
    const drawn = newNote(62, secondBeat, secondBeat, 960, length, regionStart);
    expect(drawn).toEqual({ pitch: 62, start: secondBeat, length: 960 });
    const anchor = { ...first, ...drawn };
    const [moved] = movePatches([anchor], anchor, 900, 0, 960, length, regionStart);
    expect(moved?.start).toBe(1920 - regionStart);
    const [resized] = resizePatches([anchor], anchor, 900, 960, length, regionStart);
    expect(resized?.length).toBe(2880 - regionStart - anchor.start);
  });

  it('fills only the portion of the global cell inside the region on click', () => {
    const click = (tick: number) => newNote(60, tick, tick, 240, 920, 100);
    expect(click(5)).toEqual({ pitch: 60, start: 0, length: 140 });
    expect(click(145)).toEqual({ pitch: 60, start: 140, length: 240 });
    expect(click(920)).toEqual({ pitch: 60, start: 860, length: 60 });
    expect(newNote(60, 19, 19, 240, 40, 100)).toEqual({ pitch: 60, start: 0, length: 40 });
  });

  it('draws the same span between project grid lines in either direction', () => {
    for (const [from, to] of [
      [380, 860],
      [860, 380],
    ] as const) {
      expect(newNote(60, from, to, 240, 920, 100)).toEqual({
        pitch: 60,
        start: 380,
        length: 480,
      });
    }
  });

  it('snaps a selection to a global triplet and keeps the relative written timing', () => {
    const notes = [first, second];
    // The grabbed note starts at project tick 550. Dragging to 755 snaps to 640.
    expect(movePatches(notes, first, 205, 0, 320, 1920, 470).map((n) => n.start)).toEqual([
      170, 650,
    ]);
    // Its end is project tick 950. Dragging to 1140 snaps to 1280.
    expect(resizePatches(notes, first, 190, 320, 1920, 470).map((n) => n.length)).toEqual([
      730, 570,
    ]);
  });

  it('clamps the entire group at both region boundaries even when neither is on the grid', () => {
    const notes = [first, second];
    expect(movePatches(notes, first, -2000, 0, 320, 920, 100).map((n) => n.start)).toEqual([
      0, 480,
    ]);
    expect(movePatches(notes, second, 2000, 0, 320, 920, 100).map((n) => n.start)).toEqual([
      200, 680,
    ]);
    expect(resizePatches(notes, first, 2000, 320, 920, 100).map((n) => n.length)).toEqual([
      520, 360,
    ]);
  });
});
