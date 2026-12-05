<!-- Draws evenly spaced heights across a region and allows individual samples to be edited. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import type { CurveControl } from '../kit.ts';

const props = defineProps<{ control: CurveControl; value: number[] }>();
const emit = defineEmits<{ change: [value: number[], options: { live: boolean }] }>();
const drawing = ref<number[] | null>(null);
const samples = computed(() => drawing.value ?? props.value);
const points = computed(() => {
  if (samples.value.length === 1) {
    const y = 100 * (1 - (samples.value[0] ?? 0));
    return '0,' + y + ' 100,' + y;
  }
  return samples.value
    .map((height, i) => (100 * i) / (samples.value.length - 1) + ',' + 100 * (1 - height))
    .join(' ');
});
let pointer: number | null = null;
let lastIndex = 0;

function draw(event: PointerEvent, live: boolean) {
  if (pointer !== event.pointerId || !drawing.value) return;
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const values = [...drawing.value];
  const x = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
  const index = Math.round(x * (values.length - 1));
  const height = Math.max(0, Math.min(1, 1 - (event.clientY - box.top) / box.height));
  // Fill skipped samples during a fast swipe so the line follows the entire stroke.
  if (event.type !== 'pointerdown' && lastIndex !== index) {
    const from = values[lastIndex] ?? height;
    const direction = Math.sign(index - lastIndex);
    for (let i = lastIndex + direction; i !== index; i += direction) {
      values[i] = from + (height - from) * ((i - lastIndex) / (index - lastIndex));
    }
  }
  values[index] = height;
  lastIndex = index;
  drawing.value = live ? values : null;
  if (!live) pointer = null;
  emit('change', values, { live });
}

function start(event: PointerEvent) {
  if (event.button !== 0 || pointer !== null) return;
  pointer = event.pointerId;
  (event.currentTarget as HTMLElement).setPointerCapture(pointer);
  drawing.value = props.value.length ? [...props.value] : Array<number>(16).fill(0);
  draw(event, true);
}

function finishGesture() {
  if (!drawing.value) return;
  const values = drawing.value;
  pointer = null;
  drawing.value = null;
  emit('change', values, { live: false });
}

function finishInterrupted(event: PointerEvent) {
  if (event.pointerId === pointer) finishGesture();
}

defineExpose({ finishGesture });

function setSample(index: number, event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const values = props.value.length ? [...props.value] : Array<number>(16).fill(0);
  if (!Number.isFinite(input.valueAsNumber)) {
    input.value = String(values[index] ?? 0);
    return;
  }
  values[index] = Math.min(1, Math.max(0, input.valueAsNumber));
  input.value = String(values[index]);
  emit('change', values, { live: false });
}
</script>

<template>
  <div role="group" :aria-label="control.label">
    <div
      class="plot"
      aria-hidden="true"
      @pointerdown="start"
      @pointermove="draw($event, true)"
      @pointerup="draw($event, false)"
      @pointercancel="finishInterrupted"
      @lostpointercapture="finishInterrupted"
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <polygon :points="'0,100 ' + points + ' 100,100'" />
        <polyline :points="points" vector-effect="non-scaling-stroke" />
      </svg>
      <div v-if="control.ends" class="ends">
        <span>{{ control.ends[1] }}</span>
        <span>{{ control.ends[0] }}</span>
      </div>
    </div>
    <details>
      <summary>Edit samples</summary>
      <div class="inputs">
        <label v-for="n in samples.length || 16" :key="n">
          <span>{{ n }}</span>
          <input
            type="number"
            min="0"
            max="1"
            step="0.01"
            :aria-label="control.label + ', sample ' + n"
            :value="Number((samples[n - 1] ?? 0).toFixed(3))"
            @change="setSample(n - 1, $event)"
          />
        </label>
      </div>
    </details>
  </div>
</template>

<style scoped>
.plot {
  position: relative;
  height: 80px;
  overflow: hidden;
  cursor: crosshair;
  touch-action: none;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background-color: var(--panel);
  background-image:
    linear-gradient(to right, var(--line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--line) 1px, transparent 1px);
  background-size: 25% 25%;
}
svg {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
polyline {
  stroke: var(--fg);
  stroke-width: 2;
  fill: none;
}
polygon {
  fill: var(--fg);
  opacity: 0.07;
}
.ends {
  position: absolute;
  inset: 5px 7px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: flex-start;
  font: 10px var(--mono);
  color: var(--fg);
  pointer-events: none;
}
.ends span {
  background: var(--panel);
  padding: 0 2px;
}
details {
  margin-top: 5px;
  font-size: 11px;
}
summary {
  cursor: pointer;
  width: fit-content;
}
.inputs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-top: 6px;
}
label {
  display: flex;
  align-items: center;
  gap: 3px;
}
input {
  width: 8ch;
  color: var(--fg);
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 2px;
  font: 11px var(--mono);
}
</style>
