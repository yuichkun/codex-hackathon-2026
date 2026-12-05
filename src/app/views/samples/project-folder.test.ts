// Open a real saved project whose folder and display title differ. Exercise both editor
// entry points against its storage so an import into the display-name folder cannot pass.
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRenderer } from 'vue';
import { expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../../../core/fixtures.ts';
import { PPQ } from '../../../core/schema.ts';
import type { HostAi, HostApi } from '../../../host/api.ts';
import { createBrowserHost } from '../../../host/browser.ts';
import { createStorage } from '../../../host/storage.ts';
import { createAppState } from '../../app-state.ts';
import { useSampleBrowser } from './browser.ts';

// No DOM is needed to mount the composition function and clean up its subscriptions.
const renderer = createRenderer<object, object>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  parentNode: () => null,
  nextSibling: () => null,
  insert() {},
  remove() {},
  patchProp() {},
  setText() {},
  setElementText() {},
});

// Two signed mono PCM frames at 8 kHz.
function wave() {
  const file = Buffer.alloc(48);
  file.write('RIFF');
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(8000, 24);
  file.writeUInt32LE(16000, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(4, 40);
  file.writeInt16LE(4096, 44);
  file.writeInt16LE(-4096, 46);
  return file;
}

it('places browser and AI samples in the loaded folder and undoes each edit in order', async () => {
  const library = await mkdtemp(join(tmpdir(), 'sample-project-'));
  const folder = 'Session folder';
  const title = 'Different song title';
  const storage = createStorage(library);
  const imports = vi.spyOn(storage, 'importAudio');
  const serveTools = vi.fn<HostAi['serveTools']>();
  const bytes = wave();
  const sample = {
    id: 'loop',
    name: 'Loop',
    path: 'drums/loop.wav',
    seconds: 2 / 8000,
    tags: [],
  };
  const defaults = createBrowserHost();
  const host: HostApi = {
    ...defaults,
    kind: 'electron',
    engine: { kind: 'native', send: vi.fn(), on: () => () => {}, request: vi.fn() },
    storage,
    samples: { list: async () => [sample], bytes: async () => bytes, onChange: () => () => {} },
    ai: {
      serveTools,
      status: async () => ({ state: 'ready' }),
      onStatus: () => () => {},
      onEvent: () => () => {},
      send: vi.fn(),
      steer: vi.fn(),
      setModel: vi.fn(),
      stop: vi.fn(),
    },
    skills: { ...defaults.skills, list: async () => [] },
  };
  const project = {
    ...demoProject,
    name: title,
    tracks: [{ ...demoProject.tracks[0]!, regions: [] }],
  };
  try {
    await storage.saveProject(folder, project);
    const state = createAppState(host);
    let browser!: ReturnType<typeof useSampleBrowser>;
    const view = renderer.createApp({
      setup() {
        browser = useSampleBrowser(host.samples, state.sampleActions, () => state.session.value);
        return () => null;
      },
    });
    view.mount({});
    try {
      await state.loaded;
      expect(state.project.value.name).toBe(title);
      const track = project.tracks[0]!.id;
      state.setSession({
        playhead: 9 * PPQ,
        selection: {
          ...state.session.value.selection,
          tracks: [track],
          range: { start: 2 * PPQ, length: PPQ },
        },
      });
      await browser.place(sample.id);
      expect(browser.error.value).toBe('');
      const [run] = serveTools.mock.calls[0]!;
      const result = await run({
        name: 'place_sample',
        input: { id: sample.id, track, start: 4.5 },
        agent: 'codex',
      });
      expect(result.ok).toBe(true);
      expect(imports.mock.calls.map(([location]) => location)).toEqual([folder, folder]);
      expect(await readdir(join(library, 'projects'))).toEqual([folder]);
      const clips = state.project.value.tracks[0]!.regions.filter(
        (region) => region.kind === 'audio',
      );
      expect(clips.map((clip) => clip.start)).toEqual([2 * PPQ, 4.5 * PPQ]);
      expect(state.store.history.map((edit) => edit.author)).toEqual([
        { kind: 'human' },
        { kind: 'ai', agent: 'codex' },
      ]);
      for (const clip of clips) {
        const file = await storage.pathOf(folder, clip.audio.file);
        expect(await readFile(file)).toEqual(bytes);
      }
      expect(state.undo()).toBe(true);
      expect(state.project.value.tracks[0]!.regions.map((region) => region.id)).toEqual([
        clips[0]!.id,
      ]);
      expect(state.undo()).toBe(true);
      expect(state.project.value.tracks[0]!.regions).toEqual([]);
      expect(state.store.history).toHaveLength(0);
    } finally {
      view.unmount();
      state.dispose();
    }
  } finally {
    await rm(library, { recursive: true, force: true });
  }
});
