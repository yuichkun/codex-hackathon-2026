// Apply the same text and metadata filters to samples requested by the browser and AI.
import type { SampleInfo } from '../../../host/api.ts';

export interface SampleFilters {
  query?: string;
  bpm?: number;
  minBpm?: number;
  maxBpm?: number;
  minSeconds?: number;
  maxSeconds?: number;
  key?: string;
  kind?: string;
  tags?: readonly string[];
}

function normalize(term: string): string {
  return term.trim().toLowerCase();
}

function within(value: number | undefined, min?: number, max?: number): boolean {
  if (min === undefined && max === undefined) return true;
  return (
    value !== undefined &&
    (min === undefined || value >= min) &&
    (max === undefined || value <= max)
  );
}

export function searchSamples(
  samples: readonly SampleInfo[],
  filters: SampleFilters = {},
): SampleInfo[] {
  const words = normalize(filters.query ?? '')
    .split(/\s+/)
    .filter(Boolean);
  const key = normalize(filters.key ?? '');
  const kind = normalize(filters.kind ?? '');
  const tags = filters.tags?.map(normalize).filter(Boolean) ?? [];
  return samples.filter((sample) => {
    if (key && normalize(sample.key ?? '') !== key) return false;
    if (kind && normalize(sample.kind ?? '') !== kind) return false;
    if (filters.bpm !== undefined && sample.bpm !== filters.bpm) return false;
    if (!within(sample.bpm, filters.minBpm, filters.maxBpm)) return false;
    if (!within(sample.seconds, filters.minSeconds, filters.maxSeconds)) return false;
    const sampleTags = sample.tags.map(normalize);
    if (!tags.every((tag) => sampleTags.includes(tag))) return false;
    const tempo = sample.bpm === undefined ? '' : `${sample.bpm}bpm`;
    const text = [sample.name, sample.path, sample.kind, sample.key, tempo, ...sampleTags]
      .join(' ')
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
