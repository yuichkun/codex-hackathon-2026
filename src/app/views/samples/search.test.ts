// The library UI and AI search use the same inclusive ranges and metadata matching.
import { describe, expect, it } from 'vite-plus/test';
import type { SampleInfo } from '../../../host/api.ts';
import { searchSamples } from './search.ts';

const loop: SampleInfo = {
  id: 'a',
  name: 'Pocket loop',
  path: 'drums/pocket.wav',
  seconds: 2.5,
  bpm: 90,
  key: 'Dm',
  kind: 'loop',
  tags: ['Dry', 'Brush'],
};
const chord: SampleInfo = {
  id: 'b',
  name: 'Felt chord',
  path: 'keys/chord.aiff',
  seconds: 1.25,
  bpm: 110,
  key: 'D',
  kind: 'chord',
  tags: ['Soft'],
};
const hit: SampleInfo = {
  id: 'c',
  name: 'Stick',
  path: 'drums/stick.wav',
  seconds: 0.125,
  tags: [],
};
const samples = [loop, chord, hit];

describe('searchSamples', () => {
  it('matches every query word across names, folders and metadata in any order', () => {
    expect(searchSamples(samples, { query: ' brush 90BPM Drums Pocket ' })).toEqual([loop]);
    expect(searchSamples(samples, { query: 'pocket soft' })).toEqual([]);
  });
  it('uses inclusive tempo and duration bounds and an exact BPM filter', () => {
    expect(searchSamples(samples, { minBpm: 90, maxBpm: 110 })).toEqual([loop, chord]);
    expect(searchSamples(samples, { bpm: 90 })).toEqual([loop]);
    expect(searchSamples(samples, { minSeconds: 0.125, maxSeconds: 1.25 })).toEqual([chord, hit]);
  });
  it('combines case-insensitive key, kind and all requested tags', () => {
    expect(searchSamples(samples, { key: 'dm', kind: 'LOOP', tags: ['dry', 'BRUSH'] })).toEqual([
      loop,
    ]);
    expect(searchSamples(samples, { key: 'D' })).toEqual([chord]);
    expect(searchSamples(samples, { tags: ['Dry', 'Soft'] })).toEqual([]);
  });
  it('keeps the original order and untagged samples when filters are cleared', () => {
    expect(searchSamples(samples, { query: ' ', kind: '', key: '', tags: [] })).toEqual(samples);
  });
});
