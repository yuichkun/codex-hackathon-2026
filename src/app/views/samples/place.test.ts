// Exercise catalog search, import and the undo step through the actual page-tool handlers.
import { expect, it, vi } from 'vite-plus/test';
import { createToolHandlers } from '../../../ai/handlers.ts';
import { demoProject } from '../../../core/fixtures.ts';
import { PPQ } from '../../../core/schema.ts';
import { createStore } from '../../../core/store.ts';
import type { HostSamples, HostStorage, SampleInfo } from '../../../host/api.ts';
import { createSampleActions } from './place.ts';

function setup() {
  const store = createStore(demoProject);
  const sample: SampleInfo = {
    id: 's-drums',
    name: 'Evening drums',
    path: 'drums/drum (loop).aiff',
    bpm: 90,
    key: 'Dm',
    kind: 'drums',
    seconds: 1.2,
    tags: ['brushes'],
  };
  const bytes = new Uint8Array([1, 2, 3]);
  const catalog = {
    list: async () => [sample, { ...sample, name: 'Keys', id: 's-keys', kind: 'keys' }],
    bytes: vi.fn(async () => bytes),
    onChange: () => () => {},
  } satisfies HostSamples;
  const storage = {
    listProjects: vi.fn(),
    loadProject: vi.fn(),
    saveProject: vi.fn(),
    pathOf: vi.fn(),
    importAudio: vi.fn<HostStorage['importAudio']>().mockResolvedValue({
      file: 'audio/take.aiff',
      durationSec: 0,
    }),
  } satisfies HostStorage;
  let folder = 'SavedSession';
  const samples = createSampleActions({ samples: catalog, storage }, store, () => folder)!;
  const run = createToolHandlers({
    store,
    samples,
    engine: () => {
      throw new Error('No engine needed');
    },
    skills: { list: vi.fn(), guide: vi.fn(), trySkill: vi.fn() },
  });
  const call = (name: string, input: unknown) => run({ name, input, agent: 'codex' });
  return {
    store,
    call,
    samples,
    catalog,
    storage,
    bytes,
    changeFolder: () => {
      folder = 'New song';
    },
  };
}

it('finds the catalog ID with shared metadata filters and reports length in quarter notes', async () => {
  const { call, catalog, storage } = setup();
  const result = await call('search_samples', {
    query: 'brushes',
    kind: 'drums',
    key: 'dm',
    bpm: 90,
  });
  expect(result.ok).toBe(true);
  expect(JSON.parse(result.text)).toEqual([
    {
      id: 's-drums',
      name: 'Evening drums',
      length: 2,
      bpm: 90,
      key: 'Dm',
      kind: 'drums',
      tags: ['brushes'],
    },
  ]);
  expect(catalog.bytes).not.toHaveBeenCalled();
  expect(storage.importAudio).not.toHaveBeenCalled();
});

it('imports the selected sample into the open folder, then commits one attributed and undoable region', async () => {
  const { store, call, catalog, storage, bytes } = setup();
  const before = store.project;
  const result = await call('place_sample', { id: 's-drums', track: 't2', start: 1.5 });
  expect(result.ok).toBe(true);
  expect(catalog.bytes).toHaveBeenCalledWith('s-drums');
  expect(storage.importAudio).toHaveBeenCalledWith('SavedSession', {
    name: 'drum _loop_.aiff',
    bytes,
  });
  const placed = store.project.tracks[1]!.regions.at(-1)!;
  expect(placed).toMatchObject({
    kind: 'audio',
    start: 1.5 * PPQ,
    length: 2 * PPQ,
    name: 'Evening drums',
    audio: { file: 'audio/take.aiff', durationSec: 1.2 },
  });
  expect(result.text).toContain(placed.id);
  expect(store.history).toMatchObject([{ author: { kind: 'ai', agent: 'codex' } }]);
  expect(store.undo()).toBe(true);
  expect(store.project.tracks).toEqual(before.tracks);
  expect(store.history).toHaveLength(0);
});

it('rejects unknown IDs, tracks and invalid positions before reading bytes or importing', async () => {
  const { store, call, catalog, storage } = setup();
  for (const input of [
    { id: 'missing', track: 't1', start: 0 },
    { id: 's-drums', track: 'missing', start: 0 },
    { id: 's-drums', track: 't1', start: -1 },
  ]) {
    expect((await call('place_sample', input)).ok).toBe(false);
  }
  expect(catalog.bytes).not.toHaveBeenCalled();
  expect(storage.importAudio).not.toHaveBeenCalled();
  expect(store.history).toHaveLength(0);
});

it('keeps a pending import out of a newly opened project', async () => {
  const { store, samples, storage, changeFolder } = setup();
  storage.importAudio.mockImplementationOnce(async () => {
    changeFolder();
    return { file: 'audio/take.aiff', durationSec: 0 };
  });
  await expect(samples.place('s-drums', 't1', 0, { kind: 'human' })).rejects.toThrow(
    'project changed',
  );
  expect(store.history).toHaveLength(0);
});
