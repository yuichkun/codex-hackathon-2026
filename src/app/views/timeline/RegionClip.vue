<script setup lang="ts">
// A region on its track's time axis. The timeline owns selection and drag gestures.
import { computed } from 'vue';
import type { Region } from '../../../core/schema.ts';

const props = defineProps<{
  region: Region;
  selected: boolean;
  pixelsPerTick: number;
}>();

const emit = defineEmits<{
  begin: [event: PointerEvent, mode: 'move' | 'resize'];
  select: [];
}>();

const sourceName = computed(() => {
  if (props.region.kind === 'audio') return 'Audio';
  if (props.region.source.kind === 'skill') return 'Skill';
  if (props.region.source.kind === 'generated') return 'Generated';
  return 'Notes';
});

const title = computed(() => {
  const region = props.region;
  if (region.name) return region.name;
  if (region.kind === 'audio') return region.audio.file;
  if (region.source.kind === 'skill') return region.source.skill;
  return 'Note region';
});

// Fit the written pitches to the preview, keeping at least an octave of vertical space.
const noteWindow = computed(() => {
  const region = props.region;
  if (region.kind !== 'notes' || !region.notes.length) return undefined;
  let lowest = 127;
  let highest = 0;
  for (const note of region.notes) {
    lowest = Math.min(lowest, note.pitch);
    highest = Math.max(highest, note.pitch);
  }
  const height = Math.max(12, highest - lowest + 4);
  const top = 127 - (highest + lowest) / 2 - height / 2;
  return { viewBox: `0 ${top} ${region.length} ${height}`, thickness: height * 0.085 };
});

function begin(event: PointerEvent, mode: 'move' | 'resize') {
  if (event.isPrimary && event.button === 0) emit('begin', event, mode);
}
</script>

<template>
  <button
    type="button"
    class="region-clip"
    :class="[region.source.kind, { audio: region.kind === 'audio', selected, muted: region.mute }]"
    :style="{
      left: region.start * pixelsPerTick + 'px',
      width: region.length * pixelsPerTick + 'px',
    }"
    :data-region-id="region.id"
    :aria-label="`${title}, ${sourceName} region`"
    :aria-pressed="selected"
    :title="title"
    @pointerdown.stop="begin($event, 'move')"
    @click.stop="$event.detail === 0 && emit('select')"
    @dblclick.stop
  >
    <span class="caption">
      <strong>{{ title }}</strong>
      <span class="source">{{ sourceName }}</span>
    </span>
    <svg
      v-if="region.kind === 'notes' && noteWindow"
      class="note-preview"
      :viewBox="noteWindow.viewBox"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect
        v-for="note in region.notes"
        :key="note.id"
        :x="note.start"
        :y="127 - note.pitch"
        :width="note.length"
        :height="noteWindow.thickness"
      />
    </svg>
    <span
      class="resize-grip"
      title="Resize region"
      aria-hidden="true"
      @pointerdown.stop="begin($event, 'resize')"
    ></span>
  </button>
</template>

<style scoped>
.region-clip {
  --ink: var(--human);
  position: absolute;
  inset-block: 6px;
  min-width: 2px;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--ink) 50%, var(--bg));
  border-left: 3px solid var(--ink);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--ink) var(--clip-fill, 9%), var(--bg));
  color: var(--clip-text, var(--ink));
  font-family: var(--font);
  letter-spacing: normal;
  text-transform: none;
  cursor: grab;
  text-align: left;
  touch-action: none;
}
.region-clip.skill {
  --ink: var(--skill);
}
.region-clip.generated {
  --ink: var(--ai);
}
.region-clip.audio {
  --ink: var(--fg);
  background-image: repeating-linear-gradient(
    135deg,
    transparent 0 4px,
    color-mix(in srgb, var(--ink) 8%, transparent) 4px 5px
  );
}
.region-clip.muted {
  opacity: 0.55;
}
.region-clip:hover {
  border-color: var(--ink);
}
.region-clip:active {
  cursor: grabbing;
}
.region-clip.selected,
.region-clip:focus-visible {
  z-index: 1;
  outline: 2px solid var(--selected);
  outline-offset: -2px;
}
.caption {
  position: absolute;
  inset: 5px 10px auto 7px;
  display: flex;
  align-items: baseline;
  gap: 8px;
  overflow: hidden;
  white-space: nowrap;
}
.caption strong {
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 650;
}
.source {
  margin-left: auto;
  font: 10px var(--mono);
}
.note-preview {
  position: absolute;
  inset-inline: 0;
  bottom: 4px;
  width: 100%;
  height: max(5px, calc(100% - 30px));
  fill: currentColor;
  pointer-events: none;
}
.resize-grip {
  position: absolute;
  inset: 0 0 0 auto;
  width: min(9px, 35%);
  cursor: ew-resize;
}
.resize-grip::after {
  position: absolute;
  inset: 32% 2px;
  border-right: 2px solid currentColor;
  opacity: 0.55;
  content: '';
}
</style>
