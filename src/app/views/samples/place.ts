// Import catalog audio into the active project and place it as one undoable edit.
// Both the sample browser and the AI use this path; only the host resolves a catalog ID.
import type { Author, Store } from '../../../core/ops.ts';
import { secondsToTicks } from '../../../core/time.ts';
import type { HostApi, HostSamples } from '../../../host/api.ts';

export interface SampleActions {
  list: HostSamples['list'];
  place(id: string, track: string, start: number, author: Author): Promise<string>;
}

export function createSampleActions(
  host: Pick<HostApi, 'samples' | 'storage'>,
  store: Store,
  projectFolder: () => string,
): SampleActions | undefined {
  const samples = host.samples;
  if (!samples) return;
  return {
    list: () => samples.list(),
    async place(id, track, start, author) {
      if (!store.project.tracks.some((item) => item.id === track)) {
        throw new Error('Choose an existing track for the sample.');
      }
      if (!Number.isSafeInteger(start) || start < 0) throw new Error('Invalid sample position.');
      const folder = projectFolder();
      const sample = (await samples.list()).find((item) => item.id === id);
      if (!sample) throw new Error('Unknown sample ID. Search the library again.');
      const bytes = await samples.bytes(sample.id);
      // The display title can be custom. Derive a portable filename from the catalog entry.
      const base = sample.path.split('/').at(-1) ?? '';
      const dot = base.lastIndexOf('.');
      const stem = base
        .slice(0, dot)
        .replace(/[^\p{L}\p{M}\p{N} _-]/gu, '_')
        .trim();
      const ext = base.slice(dot + 1).toLowerCase();
      if (!['wav', 'wave', 'aif', 'aiff', 'aifc', 'mp3'].includes(ext)) {
        throw new Error('Unsupported sample format.');
      }
      if (folder !== projectFolder()) throw new Error('The project changed during import.');
      const audio = await host.storage.importAudio(folder, {
        name: `${/^[\p{L}\p{N}_-]/u.test(stem) ? stem : 'sample' + stem}.${ext}`,
        bytes,
      });
      if (folder !== projectFolder()) throw new Error('The project changed during import.');
      // Project storage can report zero for AIFF and MP3; the catalog read their headers.
      const durationSec = audio.durationSec || sample.seconds;
      if (!Number.isFinite(durationSec) || durationSec <= 0) {
        throw new Error('Unknown sample duration.');
      }
      const result = store.commit({
        author,
        label: `Place ${sample.name}`,
        ops: [
          {
            op: 'addAudioRegion',
            track,
            start,
            name: sample.name,
            audio: { file: audio.file, durationSec },
            length: Math.max(1, secondsToTicks(durationSec, store.project.tempoBpm)),
          },
        ],
      });
      if (!result.ok) throw new Error(result.error.message);
      return result.created[0]!;
    },
  };
}
