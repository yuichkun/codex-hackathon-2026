// Project audible notes from other tracks into a region's time. Both skill input and
// history use this projection so they agree on which edits change what a skill hears.
import type { Note, Project, Region, TrackId } from './schema.ts';

export function relativeNote(note: Note, offset = 0): Omit<Note, 'id'> {
  const { pitch, start, length, velocity, startOffset, lengthOffset, spelling } = note;
  return {
    pitch,
    start: start + offset,
    length,
    velocity,
    startOffset,
    lengthOffset,
    ...(spelling === undefined ? {} : { spelling }),
  };
}

export function surroundingNotes(
  project: Project,
  trackId: TrackId,
  region: Pick<Region, 'start' | 'length'>,
) {
  const surroundings: { track: TrackId; name: string; notes: Omit<Note, 'id'>[] }[] = [];
  const hasSolo = project.tracks.some((track) => track.solo);
  const targetEnd = region.start + region.length;
  for (const other of project.tracks) {
    if (other.id === trackId || other.mute || (hasSolo && !other.solo)) continue;
    const notes: Omit<Note, 'id'>[] = [];
    for (const neighbor of other.regions) {
      if (neighbor.kind !== 'notes' || neighbor.mute) continue;
      const regionEnd = neighbor.start + neighbor.length;
      if (regionEnd <= region.start) continue;
      for (const note of neighbor.notes) {
        if (note.start >= neighbor.length) continue;
        // Use playback's piece-start and region-end limits, retaining written times for the skill.
        const playedStart = Math.max(0, neighbor.start + note.start + note.startOffset);
        const playedLength = Math.max(1, note.length + note.lengthOffset);
        const playedEnd = Math.min(regionEnd, playedStart + playedLength);
        if (playedStart < regionEnd && playedStart < targetEnd && playedEnd > region.start) {
          notes.push(relativeNote(note, neighbor.start - region.start));
        }
      }
    }
    if (notes.length > 0) {
      notes.sort((a, b) => a.start - b.start);
      surroundings.push({ track: other.id, name: other.name, notes });
    }
  }
  return surroundings;
}
