// Protect loop coordinates, selected-track placement and the atomic fallback track edit.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { PPQ } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { generatedAudioTransaction, generationRange } from './generate.ts';

const audio = { file: 'audio/fixture.wav', durationSec: 5 };
const prompt = 'Warm analog pad in a small room';
const range = { start: PPQ * 2, length: PPQ };

describe('generating audio for a loop', () => {
  it('converts the loop to seconds using the tempo and displays exclusive bar boundaries', () => {
    expect(generationRange(demoProject)).toEqual({
      start: 0,
      length: PPQ * 16,
      durationSec: 9.6,
      label: 'Bars 1–5 · 9.6 s',
    });
    expect(
      generationRange({
        ...demoProject,
        tempoBpm: 120,
        meter: { numerator: 3, denominator: 4 },
        loop: { enabled: false, start: 2 * PPQ, length: PPQ },
      }),
    ).toMatchObject({ durationSec: 0.5, label: 'Bars 1.3–2 · 0.5 s' });
  });

  it('uses the submitted range on the selected track and clips a longer file', () => {
    const store = createStore(demoProject);
    const tx = generatedAudioTransaction(store.project, range, 't2', prompt, audio);
    expect(store.commit(tx).ok).toBe(true);
    expect(store.project.tracks).toHaveLength(2);
    expect(store.project.tracks[1]!.regions.at(-1)).toMatchObject({
      kind: 'audio',
      name: 'Warm analog pad in a sma',
      ...range,
      audio,
    });
    expect(store.history).toHaveLength(1);
    expect(store.history[0]!.author).toEqual({ kind: 'human' });
    expect(store.undo()).toBe(true);
    expect(store.project.tracks).toEqual(demoProject.tracks);
    expect(store.history).toHaveLength(0);
  });

  it('keeps intervening edits and undoes the new track and region together', () => {
    const store = createStore(demoProject);
    store.commit({ author: { kind: 'human' }, ops: [{ op: 'addTrack', name: 'Bass' }] });
    const before = store.project;
    const tx = generatedAudioTransaction(store.project, range, undefined, 'Pad', audio);
    expect(store.commit(tx).ok).toBe(true);
    expect(store.project.tracks.at(-1)).toMatchObject({
      name: 'Generated',
      regions: [{ kind: 'audio', ...range, audio }],
    });
    expect(store.undo()).toBe(true);
    expect(store.project.tracks).toEqual(before.tracks);
    expect(store.history).toHaveLength(1);
  });

  it('adds nothing when the chosen track was removed during generation', () => {
    const store = createStore(demoProject);
    store.commit({ author: { kind: 'human' }, ops: [{ op: 'removeTrack', track: 't2' }] });
    const before = store.project;
    const tx = generatedAudioTransaction(store.project, range, 't2', prompt, audio);
    expect(store.commit(tx).ok).toBe(false);
    expect(store.project).toBe(before);
    expect(store.history).toHaveLength(1);
  });
});
