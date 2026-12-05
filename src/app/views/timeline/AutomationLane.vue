<!-- Draws one automation line in track time. The parent applies every point edit
     as a human transaction, including the intermediate values of a drag. -->
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import type { Transaction } from '../../../core/ops.ts';
import type { Line, LinePoint, Track } from '../../../core/schema.ts';
import { automationLabel, automationPath, lineScale, snapValue } from './automation.ts';

const props = defineProps<{ track: Track; line: Line; pixelsPerTick: number; width: number }>();
const emit = defineEmits<{ transaction: [tx: Transaction]; close: [] }>();
const plot = ref<SVGSVGElement>();
const selected = ref(-1);
const point = computed(() => props.line.points[selected.value]);
const label = computed(() => automationLabel(props.line.target));
const range = computed(() => lineScale[props.line.target.kind]);
const height = 80;
const inset = 8;
const span = height - 2 * inset;
const path = computed(() => automationPath(props.line.points, props.pixelsPerTick, props.width, y));
const maxTick = computed(() => Math.round(props.width / props.pixelsPerTick));

function y(value: number) {
  const { min, max } = range.value;
  return inset + ((max - value) / (max - min)) * span;
}

function formatValue(value: number) {
  return props.line.target.kind === 'volume' ? `${value} dB` : String(value);
}

function commit(points: LinePoint[], action: string, gesture?: string) {
  emit('transaction', {
    author: { kind: 'human' },
    label: `${action} ${label.value} point`,
    ...(gesture ? { gesture } : {}),
    ops: [{ op: 'setLine', track: props.track.id, target: props.line.target, points }],
  });
}

function insert(others: LinePoint[], next: LinePoint, action: string, gesture?: string) {
  const points = [...others, next].sort((a, b) => a.at - b.at);
  selected.value = points.indexOf(next);
  commit(points, action, gesture);
}

function removeSelected() {
  if (!point.value) return;
  const points = props.line.points.filter((_, index) => index !== selected.value);
  selected.value = Math.min(selected.value, points.length - 1);
  commit(points, 'Delete');
}

function setShape(event: Event) {
  if (!point.value) return;
  const step = (event.target as HTMLSelectElement).value === 'step';
  const points = [...props.line.points];
  points[selected.value] = { ...point.value, shape: step ? 'step' : 'linear' };
  commit(points, 'Set shape of');
}

type Drag = {
  pointer: number;
  x: number;
  y: number;
  original: LinePoint;
  last: LinePoint;
  gesture: string;
};
let drag: Drag | undefined;

function tick(value: number) {
  return Math.max(0, Math.min(maxTick.value, Math.round(value)));
}

function pointerDown(event: PointerEvent, index?: number) {
  if (drag || event.button !== 0 || !plot.value) return;
  event.preventDefault();
  plot.value.focus({ preventScroll: true });
  const bounds = plot.value.getBoundingClientRect();
  const { min, max } = range.value;
  const gesture = crypto.randomUUID();
  let original: LinePoint;
  if (index === undefined) {
    original = {
      at: tick((event.clientX - bounds.left) / props.pixelsPerTick),
      value: snapValue(
        max - ((event.clientY - bounds.top - inset) / span) * (max - min),
        props.line.target.kind,
      ),
    };
    insert(props.line.points, original, 'Add', gesture);
  } else {
    original = props.line.points[index]!;
    selected.value = index;
  }
  drag = {
    pointer: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    original,
    last: original,
    gesture,
  };
  plot.value.setPointerCapture(event.pointerId);
}

function move(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointer) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (dx === 0 && dy === 0 && drag.original === drag.last) return;
  const { min, max } = range.value;
  const at = tick(drag.original.at + dx / props.pixelsPerTick);
  const value = snapValue(drag.original.value - (dy / span) * (max - min), props.line.target.kind);
  if (at === drag.last.at && value === drag.last.value) return;
  const moved = { ...drag.original, at, value };
  insert(
    props.line.points.filter((_, i) => i !== selected.value),
    moved,
    'Move',
    drag.gesture,
  );
  drag.last = moved;
}

function finish(event: PointerEvent) {
  if (!drag || drag.pointer !== event.pointerId) return;
  if (event.type === 'pointerup') move(event);
  drag = undefined;
  if (plot.value?.hasPointerCapture(event.pointerId))
    plot.value.releasePointerCapture(event.pointerId);
}

function focusPoint() {
  void nextTick(() =>
    plot.value?.querySelector<SVGCircleElement>(`[data-point="${selected.value}"]`)?.focus(),
  );
}

function addWithKeyboard() {
  const { max, min } = range.value;
  const last = props.line.points.at(-1);
  const at = last ? tick(last.at + 32 / props.pixelsPerTick) : 0;
  const value = last?.value ?? snapValue((max + min) / 2, props.line.target.kind);
  insert(props.line.points, { at, value }, 'Add');
  focusPoint();
}

function nudge(dx: number, dy: number) {
  if (!point.value) return;
  const at = tick(point.value.at + dx / props.pixelsPerTick);
  const value = snapValue(point.value.value + dy * range.value.step, props.line.target.kind);
  if (at === point.value.at && value === point.value.value) return;
  const moved = { ...point.value, at, value };
  insert(
    props.line.points.filter((_, i) => i !== selected.value),
    moved,
    'Move',
  );
  focusPoint();
}
</script>

<template>
  <div
    class="automation-row"
    role="group"
    :aria-label="label + ' automation'"
    @keydown.delete.stop.prevent="removeSelected"
  >
    <div class="controls">
      <div class="heading">
        <strong :title="label">{{ label }}</strong>
        <button type="button" :aria-label="'Close ' + label + ' automation'" @click="emit('close')">
          ×
        </button>
      </div>
      <small>{{
        point ? formatValue(point.value) : formatValue(range.min) + ' … ' + formatValue(range.max)
      }}</small>
      <div class="actions">
        <select
          aria-label="Point interpolation"
          :disabled="!point"
          :value="point?.shape ?? 'linear'"
          @change="setShape"
        >
          <option value="linear">Linear</option>
          <option value="step">Step</option>
        </select>
        <button type="button" aria-label="Delete point" :disabled="!point" @click="removeSelected">
          Delete
        </button>
      </div>
    </div>
    <svg
      ref="plot"
      class="automation-plot"
      :height="height"
      role="group"
      tabindex="0"
      :aria-label="label + ' points. Click or press Enter to add a point.'"
      @keydown.enter.self.stop.prevent="addWithKeyboard"
      @pointerdown="pointerDown($event)"
      @pointermove="move"
      @pointerup="finish"
      @pointercancel="finish"
      @lostpointercapture="finish"
    >
      <title>
        Click to add a point. Drag to move. Select a point to change its shape or delete it.
      </title>
      <path v-if="path" :d="path" class="curve" />
      <circle
        v-for="(p, i) in line.points"
        :key="i"
        class="point"
        :class="{ selected: selected === i }"
        :data-point="i"
        :cx="p.at * pixelsPerTick"
        :cy="y(p.value)"
        r="5"
        tabindex="0"
        role="button"
        :aria-label="`${label} point at tick ${p.at}, ${formatValue(p.value)}. Use arrows to move.`"
        @focus="selected = i"
        @pointerdown.stop="pointerDown($event, i)"
        @keydown.enter.stop.prevent="selected = i"
        @keydown.space.stop.prevent="selected = i"
        @keydown.left.stop.prevent="nudge(-1, 0)"
        @keydown.right.stop.prevent="nudge(1, 0)"
        @keydown.up.stop.prevent="nudge(0, 1)"
        @keydown.down.stop.prevent="nudge(0, -1)"
      >
        <title>{{ formatValue(p.value) }} · tick {{ p.at }}</title>
      </circle>
    </svg>
  </div>
</template>

<style scoped>
.automation-row {
  display: grid;
  grid-template-columns: var(--gutter-width) var(--time-width);
  border-top: 1px solid var(--line);
}
.controls {
  position: sticky;
  left: 0;
  z-index: 3;
  display: grid;
  align-content: center;
  gap: 3px;
  padding: 4px 10px;
  border-right: 1px solid var(--line);
  background: var(--panel);
}
.heading,
.actions {
  display: flex;
  align-items: center;
  gap: 5px;
}
.heading strong {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.heading button {
  font-size: 14px;
  line-height: 1;
}
small {
  font: 10px var(--mono);
}
button,
select {
  padding: 2px 4px;
  font: 11px var(--font);
}
select {
  min-width: 0;
  color: var(--fg);
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.automation-plot {
  display: block;
  width: 100%;
  cursor: crosshair;
  touch-action: none;
  background-image:
    linear-gradient(to right, var(--line) 1px, transparent 1px),
    linear-gradient(to right, color-mix(in srgb, var(--line) 50%, transparent) 1px, transparent 1px);
  background-size:
    var(--bar-width) 100%,
    var(--beat-width) 100%;
}
.curve {
  fill: none;
  stroke: var(--fg);
  stroke-width: 1.5;
  pointer-events: none;
}
.point {
  fill: var(--bg);
  stroke: var(--fg);
  stroke-width: 1.5;
  cursor: grab;
}
.point.selected,
.point:focus-visible {
  fill: var(--human);
  stroke: var(--bg);
}
</style>
