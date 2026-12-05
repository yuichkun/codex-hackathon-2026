<!-- Hosts a track strip, its clips and the automation lanes the musician has opened. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Transaction } from '../../../core/ops.ts';
import type { Line, LineTarget, Track } from '../../../core/schema.ts';
import AutomationLane from './AutomationLane.vue';
import TrackStrip from './TrackStrip.vue';
import { automationLabel } from './automation.ts';

const props = defineProps<{
  track: Track;
  selected: boolean;
  pixelsPerTick: number;
  width: number;
}>();
const emit = defineEmits<{
  select: [];
  transaction: [transaction: Transaction];
  addRegion: [event: MouseEvent];
}>();

function key(target: LineTarget): string {
  if (target.kind === 'param') return JSON.stringify([target.slot, target.param]);
  if (target.kind === 'controller') return 'cc-' + target.controller;
  return target.kind;
}

const opened = ref(new Map<string, LineTarget>());
const choosingController = ref(false);
const controller = ref<number | ''>(1);
const lines = computed(() => new Map(props.track.lines.map((line) => [key(line.target), line])));
const targets = computed(() => {
  const choices = new Map<string, LineTarget>([
    ['volume', { kind: 'volume' }],
    ['pan', { kind: 'pan' }],
  ]);
  for (const [id, line] of lines.value) choices.set(id, line.target);
  return choices;
});
const visible = computed(() => {
  const result: Line[] = [];
  for (const [id, target] of opened.value) {
    if (
      target.kind === 'param' &&
      props.track.instrument?.id !== target.slot &&
      !props.track.effects.some((slot) => slot.id === target.slot)
    )
      continue;
    result.push(lines.value.get(id) ?? { target, points: [] });
  }
  return result;
});

function choose(event: Event) {
  const select = event.currentTarget as HTMLSelectElement;
  choosingController.value = select.value === 'choose-cc';
  const target = targets.value.get(select.value);
  if (target) opened.value.set(key(target), target);
  select.value = '';
}

function openController() {
  const number = controller.value;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 0 || number > 127) return;
  const target: LineTarget = { kind: 'controller', controller: number };
  opened.value.set(key(target), target);
  choosingController.value = false;
}
</script>

<template>
  <div class="track-row" :data-timeline-row="track.id">
    <div class="gutter">
      <TrackStrip
        :track="track"
        :selected="selected"
        @select="emit('select')"
        @transaction="emit('transaction', $event)"
      />
      <select class="targets" :aria-label="track.name + ' automation'" @change="choose">
        <option value="">Automation…</option>
        <option v-for="[id, target] in targets" :key="id" :value="id">
          {{ automationLabel(target) }}
        </option>
        <option value="choose-cc">Other MIDI CC…</option>
      </select>
      <form v-if="choosingController" class="cc-form" @submit.prevent="openController">
        <label
          >CC <input v-model.number="controller" type="number" min="0" max="127" step="1" required
        /></label>
        <button type="submit">Open</button>
      </form>
    </div>
    <div
      class="lane"
      :aria-label="track.name + ' regions'"
      @click.self="emit('select')"
      @dblclick.self="emit('addRegion', $event)"
    >
      <slot />
    </div>
  </div>
  <AutomationLane
    v-for="line in visible"
    :key="key(line.target)"
    :track="track"
    :line="line"
    :pixels-per-tick="pixelsPerTick"
    :width="width"
    @transaction="emit('transaction', $event)"
    @close="opened.delete(key(line.target))"
  />
</template>

<style scoped>
.track-row {
  display: grid;
  grid-template-columns: var(--gutter-width) var(--time-width);
  border-top: 1px solid var(--line);
  min-height: 82px;
}
.gutter {
  position: sticky;
  left: 0;
  z-index: 3;
  display: grid;
  min-width: 0;
  border-right: 1px solid var(--line);
  background: var(--bg);
}
.targets {
  margin: 0 12px 6px;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--fg);
  background: var(--panel);
  font: 11px var(--font);
}
.cc-form,
.cc-form label {
  display: flex;
  align-items: center;
  gap: 4px;
}
.cc-form {
  flex-wrap: wrap;
  margin: 0 12px 6px;
  font-size: 11px;
}
.cc-form input {
  width: 6ch;
}
.lane {
  position: relative;
  background-image:
    linear-gradient(to right, var(--line) 1px, transparent 1px),
    linear-gradient(to right, color-mix(in srgb, var(--line) 50%, transparent) 1px, transparent 1px);
  background-size:
    var(--bar-width) 100%,
    var(--beat-width) 100%;
}
</style>
