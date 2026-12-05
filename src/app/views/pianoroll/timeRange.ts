// The visible time axis always contains the written region. In Played mode it
// also contains early attacks and releases beyond the end of the region.
import type { NoteRegion } from '../../../core/schema.ts';
import { displaySpan } from './grid.ts';

export interface TimeRange {
  start: number;
  end: number;
}

export function pianoRollRange(region: NoteRegion, mode: 'written' | 'played'): TimeRange {
  let start = 0;
  let end = region.length;
  if (mode === 'played') {
    for (const note of region.notes) {
      const span = displaySpan(note, mode);
      start = Math.min(start, span.start);
      end = Math.max(end, span.start + Math.max(1, span.length));
    }
  }
  return { start, end };
}
