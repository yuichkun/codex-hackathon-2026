<!-- Edits the line a number control follows over the region.
     Pointer moves are previewed locally and committed together on release. -->
<script lang="ts">
import type { CurvePoint } from '../../core/schema.ts';
import type { NumberControl } from '../kit.ts';

// Time is a fraction of a single region. Allow a few rounding errors in that unit.
function samePosition(a: number, b: number) {
  return Math.abs(a - b) <= Number.EPSILON * 4;
}

function canonicalPosition(at: number) {
  // Arrow keys advance one percent. Snap only roundoff next to that grid;
  // pointer edits and existing automation can have arbitrary precision.
  const percent = Math.round(at * 100) / 100;
  return samePosition(at, percent) ? percent : at;
}

export function orderedPoints(points: readonly CurvePoint[]): CurvePoint[] {
  const ordered = points
    .map((point) => {
      const at = canonicalPosition(point.at);
      return at === point.at ? point : { ...point, at };
    })
    .sort((a, b) => a.at - b.at);
  return ordered.filter((point, i) => {
    const next = ordered[i + 1];
    return !next || !samePosition(point.at, next.at);
  });
}

export function boundPoint(
  { min, max, step }: NumberControl,
  at: number,
  value: number,
): CurvePoint {
  const snapped = step > 0 ? min + step * Math.round((value - min) / step) : value;
  return {
    at: canonicalPosition(Math.max(0, Math.min(1, at))),
    value: Math.min(max, Math.max(min, Number(snapped.toPrecision(12)))),
  };
}

export function replacePoint(
  points: readonly CurvePoint[],
  index: number,
  point: CurvePoint,
): CurvePoint[] {
  // At a shared position the newly edited point takes precedence.
  const at = canonicalPosition(point.at);
  const remaining = points.filter(
    (p, i) => i !== index && !samePosition(canonicalPosition(p.at), at),
  );
  return orderedPoints([...remaining, point]);
}

export function midpoint(control: NumberControl, points: readonly CurvePoint[]): CurvePoint {
  // Split the widest interval. Outside the drawn portion, the line holds its nearest value.
  const ordered = orderedPoints(points);
  let left = { at: 0, value: ordered[0]?.value ?? control.default };
  const end = { at: 1, value: ordered.at(-1)?.value ?? control.default };
  let widest = -1;
  let point = left;
  for (const right of [...ordered, end]) {
    const span = right.at - left.at;
    if (span > widest) {
      widest = span;
      point = boundPoint(control, left.at + span / 2, (left.value + right.value) / 2);
    }
    left = right;
  }
  return point;
}
</script>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

const props = defineProps<{ control: NumberControl; points: CurvePoint[] }>();
const emit = defineEmits<{ change: [points: CurvePoint[]] }>();

const plot = ref<HTMLDivElement>();
const selected = ref(0);
const addButton = ref<HTMLButtonElement>();
const drag = ref<{
  pointerId: number;
  index: number;
  startX: number;
  startY: number;
  origin: CurvePoint;
  preview: CurvePoint;
}>();
const sourcePoints = computed(() => {
  const { min, max } = props.control;
  // A skill can change its range while a region still holds the original curve.
  return orderedPoints(props.points).map((point) => ({
    ...point,
    value: Math.max(min, Math.min(max, point.value)),
  }));
});
const points = computed(() => {
  const result = [...sourcePoints.value];
  if (drag.value) result[drag.value.index] = drag.value.preview;
  return result;
});
const selectedPoint = computed(() => points.value[selected.value]);
const line = computed(() => {
  const ordered = [...points.value].sort((a, b) => a.at - b.at);
  const first = ordered.at(0);
  const last = ordered.at(-1);
  if (!first || !last) return '';
  return [{ ...first, at: 0 }, ...ordered, { ...last, at: 1 }]
    .map((p) => `${100 * p.at},${height(p.value)}`)
    .join(' ');
});

watch(sourcePoints, (source) => {
  drag.value = undefined;
  selected.value = Math.min(selected.value, Math.max(0, source.length - 1));
});

function height(value: number) {
  const { min, max } = props.control;
  return max === min ? 50 : 100 * (1 - (value - min) / (max - min));
}

function focusPoint(index: number) {
  selected.value = index;
  void nextTick(() =>
    plot.value?.querySelector<HTMLButtonElement>(`[data-index="${index}"]`)?.focus(),
  );
}

function commit(index: number, point: CurvePoint) {
  const result = replacePoint(points.value, index, point);
  drag.value = undefined;
  emit('change', result);
  focusPoint(result.indexOf(point));
}

function pointerStart(event: PointerEvent) {
  if (!plot.value || drag.value || event.button !== 0) return;
  const bounds = plot.value.getBoundingClientRect();
  const target = (event.target as Element).closest<HTMLElement>('[data-index]');
  const index = target ? Number(target.dataset.index) : points.value.length;
  const { min, max } = props.control;
  const position = boundPoint(
    props.control,
    (event.clientX - bounds.left) / bounds.width,
    max - ((event.clientY - bounds.top) / bounds.height) * (max - min),
  );
  const origin = points.value[index] ?? position;
  selected.value = index;
  drag.value = {
    pointerId: event.pointerId,
    index,
    origin,
    preview: origin,
    startX: event.clientX,
    startY: event.clientY,
  };
  plot.value.setPointerCapture(event.pointerId);
}

function pointerMove(event: PointerEvent) {
  const gesture = drag.value;
  if (!gesture || gesture.pointerId !== event.pointerId || !plot.value) return;
  const bounds = plot.value.getBoundingClientRect();
  const { min, max } = props.control;
  gesture.preview = boundPoint(
    props.control,
    gesture.origin.at + (event.clientX - gesture.startX) / bounds.width,
    gesture.origin.value - ((event.clientY - gesture.startY) / bounds.height) * (max - min),
  );
}

function pointerEnd(event: PointerEvent) {
  const gesture = drag.value;
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  if (event.clientX !== gesture.startX || event.clientY !== gesture.startY) pointerMove(event);
  else gesture.preview = gesture.origin;
  if (
    gesture.index >= sourcePoints.value.length ||
    gesture.preview.at !== gesture.origin.at ||
    gesture.preview.value !== gesture.origin.value
  )
    commit(gesture.index, gesture.preview);
  else {
    drag.value = undefined;
    focusPoint(gesture.index);
  }
}

function cancel(event: PointerEvent) {
  if (drag.value?.pointerId === event.pointerId) drag.value = undefined;
}

function addPoint() {
  commit(points.value.length, midpoint(props.control, points.value));
}

function remove(index: number) {
  if (!points.value[index]) return;
  const result = points.value.filter((_, i) => i !== index);
  emit('change', result);
  if (result.length) focusPoint(Math.min(index, result.length - 1));
  else void nextTick(() => addButton.value?.focus());
}

function keydown(event: KeyboardEvent, index: number) {
  const point = points.value[index];
  if (!point) return;
  const step = props.control.step || (props.control.max - props.control.min) / 100;
  let { at, value } = point;
  switch (event.key) {
    case 'ArrowLeft':
      at -= 0.01;
      break;
    case 'ArrowRight':
      at += 0.01;
      break;
    case 'ArrowUp':
      value += step;
      break;
    case 'ArrowDown':
      value -= step;
      break;
    case 'Delete':
    case 'Backspace':
      event.preventDefault();
      remove(index);
      return;
    default:
      return;
  }
  event.preventDefault();
  commit(index, boundPoint(props.control, at, value));
}
</script>

<template>
  <div class="curve-editor" role="group" :aria-label="`${control.label} automation`">
    <div class="graph">
      <div
        ref="plot"
        class="plot"
        @pointerdown="pointerStart"
        @pointermove="pointerMove"
        @pointerup="pointerEnd"
        @pointercancel="cancel"
        @lostpointercapture="cancel"
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline :points="line" vector-effect="non-scaling-stroke" />
        </svg>
        <button
          v-for="(p, index) in points"
          :key="index"
          type="button"
          class="point"
          :class="{ selected: index === selected }"
          :data-index="index"
          :style="{ left: `${p.at * 100}%`, top: `${height(p.value)}%` }"
          :aria-label="`Point ${index + 1}, ${Math.round(p.at * 100)}%, value ${p.value}`"
          title="Drag or use arrow keys to move. Right-click or press Delete to remove."
          @contextmenu.prevent="remove(index)"
          @focus="selected = index"
          @keydown="keydown($event, index)"
        />
      </div>
    </div>
    <div class="editor-tools">
      <output v-if="selectedPoint" aria-label="Selected position and value" aria-live="off">
        {{ Math.round(selectedPoint.at * 100) }}% · {{ selectedPoint.value }} {{ control.unit }}
      </output>
      <button ref="addButton" type="button" @click="addPoint">Add point</button>
      <button type="button" :disabled="!selectedPoint" @click="remove(selected)">
        Remove point
      </button>
    </div>
  </div>
</template>

<style scoped>
.curve-editor {
  display: grid;
  gap: 6px;
}
.graph {
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--panel);
}
.plot {
  position: relative;
  height: 58px;
  touch-action: none;
  cursor: crosshair;
  background-image:
    linear-gradient(to right, var(--line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--line) 1px, transparent 1px);
  background-size: 25% 50%;
}
svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}
polyline {
  stroke: var(--skill);
  stroke-width: 2;
  fill: none;
}
.point {
  position: absolute;
  transform: translate(-50%, -50%);
  border: 0;
  background: transparent;
  padding: 0;
  width: 18px;
  height: 18px;
  cursor: grab;
  display: grid;
  place-items: center;
}
.point::after {
  content: '';
  width: 7px;
  height: 7px;
  border: 2px solid var(--skill);
  border-radius: 50%;
  background: var(--bg);
}
.point.selected::after {
  background: var(--skill);
}
.point:active {
  cursor: grabbing;
}
.editor-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.editor-tools output {
  margin-right: auto;
  color: var(--muted);
  font: 11px var(--mono);
}
.editor-tools button {
  font-size: 11px;
}
.editor-tools button:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
