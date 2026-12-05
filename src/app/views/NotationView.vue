<script lang="ts">
// Engrave written notes once per score change. All views share the WASM runtime,
// while each mounted score owns and releases its own Verovio toolkit.
import createVerovioModule from 'verovio/wasm';

let runtime: ReturnType<typeof createVerovioModule> | undefined;
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { VerovioToolkit } from 'verovio/esm';
import type { NoteRegion, Project, Session } from '../../core/schema.ts';
import { barTicks } from '../../core/time.ts';
import { toMusicXml } from '../notation/musicxml.ts';

const props = defineProps<{ project: Project; regions: NoteRegion[]; session: Session }>();
const toolkit = shallowRef<VerovioToolkit>();
const error = ref('');
const score = shallowRef<{ url: string; measureIds: Map<number, string> }>();
let disposed = false;
const title = computed(
  () => props.regions.map((region) => region.name || region.id).join(' · ') || 'Notation',
);
const xml = computed(() => (props.regions.length ? toMusicXml(props.project, props.regions) : ''));
const measure = computed(
  () => 1 + Math.floor(props.session.playhead / barTicks(props.project.meter)),
);
const scoreUrl = computed(() => {
  if (!score.value) return '';
  const id = score.value.measureIds.get(measure.value);
  return id ? `${score.value.url}#${encodeURIComponent(id)}` : score.value.url;
});

onMounted(async () => {
  try {
    const module = await (runtime ??= createVerovioModule());
    if (disposed) return;
    const renderer = new VerovioToolkit(module);
    toolkit.value = renderer;
    const color =
      getComputedStyle(document.documentElement).getPropertyValue('--playing').trim() || 'red';
    renderer.setOptions({
      inputFrom: 'xml',
      breaks: 'none',
      adjustPageWidth: true,
      adjustPageHeight: true,
      header: 'none',
      footer: 'none',
      scale: 50,
      mnumInterval: 1,
      svgAdditionalAttribute: ['measure@n'],
      svgCss: `.measure:target { fill: ${color}; color: ${color}; }`,
    });
  } catch {
    runtime = undefined;
    if (!disposed) error.value = 'The notation renderer could not start.';
  }
});

watch([toolkit, xml], ([renderer, musicXml], _, onCleanup) => {
  score.value = undefined;
  if (!renderer || !musicXml) return;
  try {
    if (!renderer.loadData(musicXml)) throw new Error('Invalid score');
    const svg = renderer.renderToSVG(1);
    const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const measureIds = new Map<number, string>();
    for (const group of document.querySelectorAll('g.measure[data-n]')) {
      measureIds.set(Number(group.getAttribute('data-n')), group.id);
    }
    // Keep the engraving in an isolated image. Its fragment selects the active
    // measure with :target, so moving the playhead never engraves the score again.
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    score.value = { url, measureIds };
    error.value = '';
    onCleanup(() => URL.revokeObjectURL(url));
  } catch {
    error.value = 'This score could not be displayed.';
  }
});

onBeforeUnmount(() => {
  disposed = true;
  toolkit.value?.destroy();
});
</script>

<template>
  <section class="notation" aria-label="Notation">
    <header>
      <h2>{{ title }}</h2>
      <span v-if="regions.length" class="position">Measure {{ measure }}</span>
    </header>
    <p v-if="!regions.length">Select a note region to see its score.</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <div v-else-if="scoreUrl" class="sheet" tabindex="0" aria-label="Scrollable score">
      <img :src="scoreUrl" :alt="`Score for ${title}. Playhead at measure ${measure}.`" />
    </div>
    <p v-else role="status">Loading score…</p>
  </section>
</template>

<style scoped>
.notation {
  min-width: 0;
  color: var(--fg);
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 18px 22px;
  border-bottom: 1px solid var(--line);
}
h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
.position {
  font: 12px var(--mono);
}
.position::before {
  content: '';
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-right: 8px;
  background: var(--playing);
}
.sheet {
  overflow-x: auto;
  padding: 14px 0;
  /* The engraving is ink on paper, so a dark display gives it a sheet. */
  background: var(--score-paper, transparent);
}
img {
  display: block;
  margin: 0 auto;
}
p {
  padding: 22px;
  margin: 0;
  color: var(--muted);
}
p[role='alert'] {
  color: var(--warning);
}
</style>
