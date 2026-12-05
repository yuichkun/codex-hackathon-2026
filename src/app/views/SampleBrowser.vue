<!-- Browse the sample catalog and send audition or placement requests to its host. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import type { SampleInfo } from '../../host/api.ts';
import { searchSamples } from './samples/search.ts';

const props = defineProps<{
  samples: readonly SampleInfo[];
  track?: string;
  previewing?: string;
}>();
const emit = defineEmits<{ preview: [id: string]; place: [id: string] }>();
const query = ref('');
const kind = ref('');
const key = ref('');
const tag = ref('');
const minBpm = ref<number | ''>('');
const maxBpm = ref<number | ''>('');
const minSeconds = ref<number | ''>('');
const maxSeconds = ref<number | ''>('');

function options(values: (string | undefined)[]) {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort((a, b) =>
    a.localeCompare(b),
  );
}

const kinds = computed(() => options(props.samples.map((sample) => sample.kind)));
const keys = computed(() => options(props.samples.map((sample) => sample.key)));
const tags = computed(() => options(props.samples.flatMap((sample) => sample.tags)));
const matches = computed(() =>
  searchSamples(props.samples, {
    query: query.value,
    kind: kind.value,
    key: key.value,
    tags: tag.value ? [tag.value] : [],
    minBpm: minBpm.value === '' ? undefined : minBpm.value,
    maxBpm: maxBpm.value === '' ? undefined : maxBpm.value,
    minSeconds: minSeconds.value === '' ? undefined : minSeconds.value,
    maxSeconds: maxSeconds.value === '' ? undefined : maxSeconds.value,
  }),
);

function drag(event: DragEvent, id: string) {
  if (!event.dataTransfer) return;
  event.dataTransfer.effectAllowed = 'copy';
  event.dataTransfer.setData('application/x-daw-sample-id', id);
}
</script>

<template>
  <section class="sample-browser" aria-label="Sample library" @keydown.space.stop>
    <header>
      <h2 class="own-heading">Sample library</h2>
      <span role="status">{{ matches.length }} of {{ samples.length }} samples</span>
    </header>
    <div class="filters">
      <label class="search">
        Search
        <input v-model="query" type="search" placeholder="Name, folder or tag" />
      </label>
      <label>
        Kind
        <select v-model="kind">
          <option value="">All kinds</option>
          <option v-for="value in kinds" :key="value">{{ value }}</option>
        </select>
      </label>
      <label>
        Key
        <select v-model="key">
          <option value="">All keys</option>
          <option v-for="value in keys" :key="value">{{ value }}</option>
        </select>
      </label>
      <label>
        Tag
        <select v-model="tag">
          <option value="">All tags</option>
          <option v-for="value in tags" :key="value">{{ value }}</option>
        </select>
      </label>
    </div>
    <details class="ranges">
      <summary>Tempo and length</summary>
      <div class="filters">
        <label>Min BPM<input v-model.number="minBpm" type="number" min="0" step="any" /></label>
        <label>Max BPM<input v-model.number="maxBpm" type="number" min="0" step="any" /></label>
        <label
          >Min seconds<input v-model.number="minSeconds" type="number" min="0" step="any"
        /></label>
        <label
          >Max seconds<input v-model.number="maxSeconds" type="number" min="0" step="any"
        /></label>
      </div>
    </details>
    <ul v-if="matches.length">
      <li
        v-for="sample in matches"
        :key="sample.id"
        draggable="true"
        @dragstart="drag($event, sample.id)"
      >
        <button
          type="button"
          class="preview"
          :aria-label="`${previewing === sample.id ? 'Stop' : 'Preview'} ${sample.name}`"
          :aria-pressed="previewing === sample.id"
          :title="sample.path"
          @click="emit('preview', sample.id)"
        >
          <span class="play-icon" aria-hidden="true"></span>
          <span class="identity">
            <strong>{{ sample.name }}</strong>
            <small>{{
              [sample.kind, ...sample.tags].filter(Boolean).join(' · ') || sample.path
            }}</small>
          </span>
        </button>
        <span class="facts">
          <span v-if="sample.bpm !== undefined">{{ sample.bpm }} BPM</span>
          <span v-if="sample.key">{{ sample.key }}</span>
          <span>{{ sample.seconds.toLocaleString('en', { maximumFractionDigits: 2 }) }} s</span>
        </span>
        <button
          type="button"
          class="place"
          :disabled="track === undefined"
          :aria-label="`Place ${sample.name}`"
          :title="track === undefined ? 'Select a track to place a sample.' : `Place on ${track}`"
          @click="emit('place', sample.id)"
        >
          Place
        </button>
      </li>
    </ul>
    <p v-else-if="samples.length" class="empty">No samples match these filters.</p>
    <p v-else class="empty">Add WAV, AIFF or MP3 files to your library’s samples folder.</p>
  </section>
</template>

<style scoped>
.sample-browser {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
}
header,
.filters,
.facts {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 12px;
}
header {
  justify-content: space-between;
}
h2 {
  margin: 0;
  font-size: 16px;
}
header span,
small,
.empty {
  color: var(--muted);
}
.filters {
  align-items: end;
  margin-block: 12px;
}
label {
  display: grid;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
}
.search {
  flex: 1 1 12rem;
}
input,
select {
  min-width: 0;
  max-width: 100%;
  height: 30px;
  padding-inline: 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--fg);
  background: var(--bg);
  font: inherit;
}
input[type='number'] {
  width: 7rem;
}
summary {
  width: fit-content;
  cursor: pointer;
  font-size: 12px;
}
ul {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  max-height: 22rem;
  overflow-y: auto;
}
li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  padding-block: 7px;
  border-top: 1px solid var(--line);
}
.preview {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 3px;
  border: 0;
  text-align: left;
}
.preview:hover {
  background: var(--panel);
}
.play-icon {
  flex: none;
  width: 24px;
  display: grid;
  place-items: center;
}
.play-icon::before {
  content: '';
  border-block: 5px solid transparent;
  border-inline-start: 8px solid currentColor;
}
.preview[aria-pressed='true'] .play-icon::before {
  width: 8px;
  height: 8px;
  border: 0;
  background: var(--playing);
}
.identity {
  min-width: 0;
}
.identity strong,
.identity small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.identity small {
  margin-top: 2px;
}
.facts {
  justify-content: end;
  font: 12px var(--mono);
  font-variant-numeric: tabular-nums;
}
.place:disabled {
  color: var(--muted);
  cursor: default;
}
.empty {
  padding-top: 10px;
  border-top: 1px solid var(--line);
  margin-bottom: 0;
}
@media (max-width: 540px) {
  li {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 3px;
  }
  .place {
    grid-column: 2;
    grid-row: 1 / 3;
  }
  .facts {
    grid-column: 1;
    padding-left: 37px;
    justify-content: start;
  }
}
</style>
