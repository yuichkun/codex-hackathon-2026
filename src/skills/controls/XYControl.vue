<!-- Positions a pair of normalized values on a pad, with precise inputs for both axes. -->
<script lang="ts">
function unit(value: number) {
  return Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
}

export function readAxisEdit(
  input: Pick<HTMLInputElement, 'value' | 'valueAsNumber'>,
  position: readonly [number, number],
  axis: number,
): [number, number] | undefined {
  const current = position[axis];
  if (current === undefined) return;
  const raw = input.valueAsNumber;
  if (!Number.isFinite(raw) || unit(raw) === unit(current)) {
    input.value = String(current);
    return;
  }
  const next: [number, number] = [...position];
  next[axis] = unit(raw);
  input.value = String(next[axis]);
  return next;
}
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { XYControl } from '../kit.ts';

const props = defineProps<{ control: XYControl; value: number[] }>();
const emit = defineEmits<{ change: [value: [number, number], options: { live: boolean }] }>();
const dragging = ref<[number, number] | null>(null);
const position = computed<[number, number]>(
  () =>
    dragging.value ?? [
      props.value[0] ?? props.control.default[0],
      props.value[1] ?? props.control.default[1],
    ],
);
let pointer: number | null = null;

function update(event: PointerEvent, live: boolean) {
  if (event.pointerId !== pointer) return;
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const next: [number, number] = [
    unit((event.clientX - box.left) / box.width),
    unit(1 - (event.clientY - box.top) / box.height),
  ];
  dragging.value = live ? next : null;
  if (!live) pointer = null;
  emit('change', next, { live });
}

function start(event: PointerEvent) {
  if (event.button !== 0 || pointer !== null) return;
  pointer = event.pointerId;
  (event.currentTarget as HTMLElement).setPointerCapture(pointer);
  update(event, true);
}

function finishGesture() {
  if (!dragging.value) return;
  const next = dragging.value;
  pointer = null;
  dragging.value = null;
  emit('change', next, { live: false });
}

function finishInterrupted(event: PointerEvent) {
  if (event.pointerId === pointer) finishGesture();
}

defineExpose({ finishGesture });

function setAxis(event: Event, axis: number) {
  const input = event.currentTarget as HTMLInputElement;
  const next = readAxisEdit(input, position.value, axis);
  if (next) emit('change', next, { live: false });
}
</script>

<template>
  <div class="xy" role="group" :aria-label="control.label">
    <div
      class="pad"
      aria-hidden="true"
      :style="{ '--x': position[0] * 100 + '%', '--y': (1 - position[1]) * 100 + '%' }"
      @pointerdown="start"
      @pointermove="update($event, true)"
      @pointerup="update($event, false)"
      @pointercancel="finishInterrupted"
      @lostpointercapture="finishInterrupted"
    >
      <span class="pin"></span>
    </div>
    <div class="axes">
      <label v-for="(axis, index) in control.axes" :key="index">
        <span>{{ axis }}</span>
        <input
          type="number"
          min="0"
          max="1"
          step="0.001"
          :aria-label="control.label + ' ' + axis"
          :value="position[index]"
          @change="setAxis($event, index)"
        />
      </label>
    </div>
  </div>
</template>

<style scoped>
.xy {
  width: 100%;
  min-width: 0;
}
.pad {
  height: 80px;
  position: relative;
  overflow: hidden;
  touch-action: none;
  cursor: crosshair;
  background-color: var(--panel);
  background-image:
    linear-gradient(to right, var(--line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--line) 1px, transparent 1px);
  background-size: 25% 25%;
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.pad::before,
.pad::after {
  content: '';
  position: absolute;
  background: var(--muted);
  pointer-events: none;
}
.pad::before {
  left: var(--x);
  top: 0;
  bottom: 0;
  width: 1px;
}
.pad::after {
  top: var(--y);
  left: 0;
  right: 0;
  height: 1px;
}
.pin {
  position: absolute;
  z-index: 1;
  left: var(--x);
  top: var(--y);
  width: 11px;
  height: 11px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  border: 2px solid var(--bg);
  background: var(--selected);
  box-shadow: 0 0 0 1px var(--selected);
  pointer-events: none;
}
.axes {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  justify-content: space-between;
  margin-top: 5px;
}
label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--fg);
}
input {
  width: 7ch;
  font: 11px var(--mono);
  color: var(--fg);
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 2px;
}
</style>
