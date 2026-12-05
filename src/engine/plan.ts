// Compile the project into a playback snapshot. Region-local written times become sounding
// times in the piece; the engine needs neither the score nor the source of a region.
import { PPQ, type PluginSlot, type Project, type Track } from '../core/schema.ts';
import type {
  Plan,
  PlanAudio,
  PlanController,
  PlanNote,
  PlanPlugin,
  PlanTrack,
} from './protocol.ts';

function compilePlugin(slot: PluginSlot): PlanPlugin {
  return {
    slot: slot.id,
    format: slot.plugin.format,
    uid: slot.plugin.uid,
    ...(slot.state !== undefined && { state: slot.state }),
    params: { ...slot.params },
    bypass: slot.bypass,
  };
}

function compileTrack(track: Track, audioPath?: (file: string) => string): PlanTrack {
  const notes: PlanNote[] = [];
  const controllers: PlanController[] = [];
  const audio: PlanAudio[] = [];

  for (const region of track.regions) {
    if (region.mute) continue;
    if (region.kind === 'audio') {
      const { file } = region.audio;
      audio.push({
        file: audioPath ? audioPath(file) : file,
        start: region.start,
        length: region.length,
        offsetSec: region.offsetSec,
        gainDb: region.gainDb,
      });
      continue;
    }

    const end = region.start + region.length;
    // Pieces of sound files a skill placed in the region, cut at the region's end.
    for (const slice of region.slices ?? []) {
      const start = region.start + slice.at;
      if (start >= end) continue;
      audio.push({
        file: audioPath ? audioPath(slice.audio.file) : slice.audio.file,
        start,
        length: Math.min(slice.length, end - start),
        offsetSec: slice.offsetSec,
        gainDb: slice.gainDb,
      });
    }
    for (const note of region.notes) {
      if (note.start >= region.length) continue;
      const start = Math.max(0, region.start + note.start + note.startOffset);
      if (start >= end) continue;
      const length = Math.min(end - start, Math.max(1, note.length + note.lengthOffset));
      notes.push({ start, length, pitch: note.pitch, velocity: note.velocity });
    }
    for (const event of region.controllers) {
      if (event.at < 0 || event.at >= region.length) continue;
      controllers.push({ ...event, at: region.start + event.at });
    }
  }

  return {
    id: track.id,
    instrument: track.instrument ? compilePlugin(track.instrument) : null,
    effects: track.effects.map(compilePlugin),
    volumeDb: track.volumeDb,
    pan: track.pan,
    mute: track.mute,
    solo: track.solo,
    notes: notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch),
    controllers: controllers.sort((a, b) => a.at - b.at),
    lines: track.lines.map(({ target, points }) => ({
      target: { ...target },
      points: points.map((point) => ({ ...point })),
    })),
    audio,
  };
}

export function compilePlan(
  project: Project,
  options: { version: number; audioPath?: (file: string) => string },
): Plan {
  return {
    version: options.version,
    ppq: PPQ,
    tempoBpm: project.tempoBpm,
    meter: { ...project.meter },
    loop: { ...project.loop },
    tracks: project.tracks.map((track) => compileTrack(track, options.audioPath)),
  };
}
