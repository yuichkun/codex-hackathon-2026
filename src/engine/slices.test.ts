// A skill's pieces of sound files: written with the region's notes, played as audio, undone in one step.
import { describe, expect, it } from 'vite-plus/test';
import { emptyProject, PPQ } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { compilePlan } from './plan.ts';

describe('audio slices of a skill region', () => {
  it('are written by replaceNotes, reach the plan cut at the region end, and leave with undo', () => {
    const store = createStore(emptyProject());
    const made = store.commit({
      author: { kind: 'human' },
      label: 'Set up',
      ops: [{ op: 'addTrack' }],
    });
    if (!made.ok) throw new Error(made.error.message);
    const track = made.created[0]!;
    const region = store.commit({
      author: { kind: 'human' },
      label: 'Region',
      ops: [{ op: 'addNoteRegion', track, start: PPQ * 4, length: PPQ * 2 }],
    });
    if (!region.ok) throw new Error(region.error.message);
    const id = region.created[0]!;
    const audio = { file: 'audio/break.wav', durationSec: 2 };
    const written = store.commit({
      author: { kind: 'human' },
      label: 'Slices',
      ops: [
        {
          op: 'replaceNotes',
          region: id,
          notes: [],
          slices: [
            { audio, at: 0, length: PPQ, offsetSec: 0.5, gainDb: 0 },
            { audio, at: PPQ, length: PPQ * 4, offsetSec: 0, gainDb: -3 },
            { audio, at: PPQ * 9, length: PPQ, offsetSec: 0, gainDb: 0 },
          ],
        },
      ],
    });
    if (!written.ok) throw new Error(written.error.message);

    const plan = compilePlan(store.project, { version: 1 });
    expect(plan.tracks[0]!.audio).toEqual([
      { file: 'audio/break.wav', start: PPQ * 4, length: PPQ, offsetSec: 0.5, gainDb: 0 },
      { file: 'audio/break.wav', start: PPQ * 5, length: PPQ, offsetSec: 0, gainDb: -3 },
    ]);

    store.undo();
    expect(compilePlan(store.project, { version: 2 }).tracks[0]!.audio).toEqual([]);
  });
});
