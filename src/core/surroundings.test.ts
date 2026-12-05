// Check the sounding intervals used by skill generation and its history.
import { expect, it } from 'vite-plus/test';
import { demoProject } from './fixtures.ts';
import { PPQ } from './schema.ts';
import { surroundingNotes } from './surroundings.ts';

it('uses sounding intervals for overlap and preserves written times and offsets', () => {
  const project = structuredClone(demoProject);
  const targetTrack = project.tracks[1]!;
  const region = targetTrack.regions[0]!;
  region.start = PPQ;
  region.length = 60;
  const keys = project.tracks[0]!;
  const phrase = keys.regions[0]!;
  if (phrase.kind !== 'notes') throw new Error('Expected a note region');
  const note = { ...phrase.notes[0]!, lengthOffset: 0 };
  phrase.notes = [
    { ...note, startOffset: 30 },
    { ...note, id: 'n2', lengthOffset: 1 },
    { ...note, id: 'n3' }, // Ends exactly at the start of the target.
    { ...note, id: 'n4', start: PPQ - 2, length: 10, lengthOffset: -8 },
  ];
  keys.regions.push({
    ...phrase,
    id: 'r3',
    start: region.start + region.length,
    notes: [
      { ...note, id: 'n5', startOffset: -1 },
      { ...note, id: 'n6' }, // Starts exactly at the end of the target.
    ],
  });
  const surroundings = surroundingNotes(project, targetTrack.id, region);
  expect(surroundings[0]!.notes).toMatchObject([
    { start: -PPQ, length: PPQ, startOffset: 30, lengthOffset: 0 },
    { start: -PPQ, length: PPQ, startOffset: 0, lengthOffset: 1 },
    { start: 60, length: PPQ, startOffset: -1, lengthOffset: 0 },
  ]);
});
