// Verify the source target, region-relative repaint window and single-step placement.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { PPQ } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { restyleTarget, restyleTransaction } from './generate.ts';

function fixture() {
  const project = structuredClone(demoProject);
  project.tempoBpm = 120;
  Object.assign(project.tracks[0]!.regions[0]!, { start: 4 * PPQ, length: 4 * PPQ });
  return project;
}

describe('restyling the selected region', () => {
  it('uses the named region, its owning track and the project tempo', () => {
    expect(restyleTarget(demoProject, 'r1')).toMatchObject({
      trackId: 't1',
      trackName: 'Keys',
      regionId: 'r1',
      start: 0,
      length: PPQ * 16,
      label: 'Keys · Phrase · 9.6 s',
      durationSec: 9.6,
      bpm: 100,
    });
    expect(restyleTarget({ ...demoProject, tempoBpm: 122.75 }, 'r2')?.bpm).toBe(123);
    expect(restyleTarget(demoProject, undefined)).toBeUndefined();
    expect(restyleTarget(demoProject, 'missing')).toBeUndefined();
  });

  it('accepts 60 seconds and rejects one tick more, even when the repaint range is short', () => {
    const project = fixture();
    const region = project.tracks[0]!.regions[0]!;
    project.loop = { enabled: true, start: region.start, length: PPQ };
    region.length = 120 * PPQ;
    expect(restyleTarget(project, region.id)).toMatchObject({
      durationSec: 60,
      tooLong: false,
      repaint: { startSec: 0, endSec: 0.5 },
    });
    region.length += 1;
    expect(restyleTarget(project, region.id)?.tooLong).toBe(true);
  });

  it.each([
    { from: 0, length: 4, expected: undefined },
    { from: 8, length: 1, expected: undefined },
    { from: 2, length: 4, expected: { startSec: 0, endSec: 1 } },
    { from: 5, length: 2, expected: { startSec: 0.5, endSec: 1.5 } },
    { from: 7, length: 3, expected: { startSec: 1.5, endSec: 2 } },
    { from: 0, length: 16, expected: { startSec: 0, endSec: 2 } },
  ])(
    'intersects a loop at quarter $from lasting $length with a region starting at quarter four',
    ({ from, length, expected }) => {
      const project = fixture();
      project.loop = { enabled: true, start: from * PPQ, length: length * PPQ };
      expect(restyleTarget(project, 'r1')!.repaint).toEqual(expected);
    },
  );

  it('places a full-region take on a fresh track and preserves the original through one Undo', () => {
    const store = createStore(fixture());
    const target = restyleTarget(store.project, 'r1')!;
    store.commit({ author: { kind: 'human' }, ops: [{ op: 'addTrack', name: 'Bass' }] });
    const prior = store.project.tracks;
    const prompt = 'Real string quartet, warm and expressive';
    const audio = { file: 'audio/mock-cover.mp3', durationSec: 2.1 };
    const result = store.commit(restyleTransaction(store.project, target, prompt, audio));
    expect(result.ok).toBe(true);
    expect(store.project.tracks.slice(0, -1)).toEqual(prior);
    expect(store.project.tracks.at(-1)).toMatchObject({
      name: 'Keys · AI',
      regions: [
        { kind: 'audio', name: prompt.slice(0, 24), start: 4 * PPQ, length: 4 * PPQ, audio },
      ],
    });
    const newId = result.ok && result.created[1];
    expect(restyleTarget(store.project, String(newId))).toMatchObject({ trackName: 'Keys · AI' });
    expect(store.history.at(-1)?.author).toEqual({ kind: 'human' });
    expect(store.undo()).toBe(true);
    expect(store.project.tracks).toEqual(prior);
    expect(store.history).toHaveLength(1);
  });
});
