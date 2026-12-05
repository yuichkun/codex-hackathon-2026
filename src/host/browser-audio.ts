// Keep imported recordings available to this tab's stand-in engine. Project files retain
// relative references; a Blob URL is allocated only when the engine needs the bytes.
import type { HostStorage } from './api.ts';

export function createBrowserAudio(): Pick<HostStorage, 'importAudio' | 'pathOf'> {
  const projects = new Map<string, Map<string, Blob | string>>();
  let decoder: OfflineAudioContext | undefined;

  return {
    async importAudio(project, { name, bytes }) {
      if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
        throw new Error('Expected an audio filename without a path.');
      }
      // The decoder takes ownership of its input. Snapshot the caller's view, including subarrays.
      const input = new Uint8Array(bytes);
      const blob = new Blob([input]);
      decoder ??= new OfflineAudioContext(1, 1, 48000);
      const { duration } = await decoder.decodeAudioData(input.buffer);
      if (!Number.isFinite(duration) || duration <= 0) throw new Error('Audio has no duration.');

      const files = projects.get(project) ?? new Map<string, Blob | string>();
      let file = 'audio/' + name;
      const dot = name.lastIndexOf('.');
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const extension = dot > 0 ? name.slice(dot) : '';
      for (let take = 2; files.has(file); take++) {
        file = `audio/${stem} (${take})${extension}`;
      }
      files.set(file, blob);
      projects.set(project, files);
      return { file, durationSec: duration };
    },
    async pathOf(project, file) {
      const files = projects.get(project);
      const asset = files?.get(file);
      if (files && asset instanceof Blob) {
        // The page owns the URL until unload; reuse it so the engine also reuses its decoded sample.
        const url = URL.createObjectURL(asset);
        files.set(file, url);
        return url;
      }
      if (typeof asset === 'string') return asset;

      throw new Error(`Audio is unavailable in this browser project: ${file}`);
    },
  };
}
