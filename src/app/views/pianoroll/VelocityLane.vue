<!-- Displays each note's played strength below the same time axis as the piano roll.
     Pointer updates within one drag share an undo gesture. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Transaction } from '../../../core/ops.ts';
import type { Note, NoteRegion } from '../../../core/schema.ts';
import { pitchName } from '../../../core/time.ts';
import type { TimeRange } from './timeRange.ts';

const props = defineProps<{
  region: NoteRegion;
  selection: string[];
  mode: 'written' | 'played';
  timeRange: TimeRange;
}>();
const emit = defineEmits<{
  transaction: [tx: Transaction];
  select: [ids: string[]];
}>();

const plot = ref<HTMLElement | null>(null);
const readOnly = computed(() => props.region.source.kind === 'skill');
const selectedNote = computed(() =>
  props.selection.length === 1
    ? props.region.notes.find((note) => note.id === props.selection[0])
    : undefined,
);

// Separate simultaneous notes into adjacent handles so each chord voice can be edited.
const groups = computed(() => {
  const onsets = new Map<number, Note[]>();
  for (const note of props.region.notes) {
    const start = note.start + (props.mode === 'played' ? note.startOffset : 0);
    const group = onsets.get(start);
    if (group) group.push(note);
    else onsets.set(start, [note]);
  }
  const { start, end } = props.timeRange;
  return Array.from(onsets, ([onset, notes]) => ({
    onset,
    at: (onset - start) / (end - start),
    notes,
  }));
});

interface Drag {
  pointer: number;
  region: string;
  id: string;
  gesture: string;
  y: number;
  height: number;
  initial: number;
  last: number;
}

let drag: Drag | null = null;

// The host can replace the focused region or delete a note during an active drag.
watch(
  () => props.region,
  (region) => {
    if (
      drag &&
      (drag.region !== region.id ||
        region.source.kind === 'skill' ||
        !region.notes.some((note) => note.id === drag?.id))
    )
      drag = null;
  },
);

function setVelocity(id: string, velocity: number, gesture?: string) {
  emit('transaction', {
    author: { kind: 'human' },
    label: 'Change note velocity',
    gesture,
    ops: [{ op: 'setNotes', region: props.region.id, notes: [{ id, velocity }] }],
  });
}

function startDrag(event: PointerEvent, note: Note) {
  if (event.button !== 0 || drag || !plot.value) return;
  const target = event.currentTarget as HTMLElement;
  target.focus({ preventScroll: true });
  if (event.shiftKey) {
    emit(
      'select',
      props.selection.includes(note.id)
        ? props.selection.filter((id) => id !== note.id)
        : [...props.selection, note.id],
    );
    return;
  }
  emit('select', [note.id]);
  if (readOnly.value) return;
  const height = plot.value.getBoundingClientRect().height;
  if (!height) return;
  target.setPointerCapture(event.pointerId);
  drag = {
    pointer: event.pointerId,
    region: props.region.id,
    id: note.id,
    gesture: crypto.randomUUID(),
    y: event.clientY,
    height,
    initial: note.velocity,
    last: note.velocity,
  };
}

function moveDrag(event: PointerEvent) {
  if (
    !drag ||
    event.pointerId !== drag.pointer ||
    readOnly.value ||
    props.region.id !== drag.region
  )
    return;
  const value = Math.round(drag.initial + ((drag.y - event.clientY) / drag.height) * 127);
  const velocity = Math.max(1, Math.min(127, value));
  if (velocity === drag.last) return;
  drag.last = velocity;
  setVelocity(drag.id, velocity, drag.gesture);
}

function endDrag(event: PointerEvent) {
  if (event.pointerId !== drag?.pointer) return;
  if (event.type === 'pointerup') moveDrag(event);
  drag = null;
}

function keyEdit(event: KeyboardEvent, note: Note) {
  if (readOnly.value) return;
  const values: Record<string, number> = {
    ArrowUp: note.velocity + 1,
    ArrowDown: note.velocity - 1,
    PageUp: note.velocity + 10,
    PageDown: note.velocity - 10,
    Home: 1,
    End: 127,
  };
  const next = values[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  emit('select', [note.id]);
  const velocity = Math.max(1, Math.min(127, next));
  if (velocity !== note.velocity) setVelocity(note.id, velocity);
}
</script>

<template>
  <section class="velocity" aria-label="Note velocities">
    <div class="key">
      <span>Velocity</span>
      <output v-if="selectedNote">{{ selectedNote.velocity }}</output>
    </div>
    <div class="lane">
      <div ref="plot" class="plot">
        <div
          v-for="{ onset, at, notes } in groups"
          :key="onset"
          class="group"
          :style="{ left: `clamp(0px, ${at * 100}%, 100% - ${notes.length * 10}px)` }"
        >
          <button
            v-for="note in notes"
            :key="note.id"
            type="button"
            role="slider"
            aria-orientation="vertical"
            aria-valuemin="1"
            aria-valuemax="127"
            :aria-valuenow="note.velocity"
            :aria-readonly="readOnly"
            :aria-label="`${note.spelling ?? pitchName(note.pitch)} velocity`"
            :title="`${note.spelling ?? pitchName(note.pitch)} · ${note.velocity}`"
            :data-velocity-id="note.id"
            class="handle"
            :class="{ selected: selection.includes(note.id), locked: readOnly }"
            :style="{ '--strength': `${(note.velocity / 127) * 100}%` }"
            @pointerdown.prevent="startDrag($event, note)"
            @pointermove="moveDrag"
            @pointerup="endDrag"
            @pointercancel="endDrag"
            @lostpointercapture="endDrag"
            @keydown="keyEdit($event, note)"
          ></button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.velocity {
  display: grid;
  grid-template-columns: var(--piano-key-width, 64px) minmax(0, 1fr);
  border-top: 1px solid var(--line);
  background: var(--panel);
}
.key {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 4px;
  border-right: 1px solid var(--line);
  padding: 10px 6px;
  font: 11px var(--font);
}
.key output {
  color: var(--human);
  font: 16px var(--mono);
}
.lane {
  position: relative;
  height: 82px;
  padding: 10px 0;
  overflow: hidden;
}
.plot {
  position: relative;
  height: 100%;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(
    to bottom,
    transparent calc(50% - 1px),
    var(--line) 50%,
    transparent 50%
  );
}
.group {
  position: absolute;
  inset-block: 0;
  display: flex;
}
.handle {
  position: relative;
  width: 10px;
  height: 100%;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--muted);
  cursor: ns-resize;
  touch-action: none;
}
.handle::before {
  content: '';
  position: absolute;
  inset: auto 2px 0;
  height: var(--strength);
  min-height: 2px;
  background: currentColor;
  border-radius: 1px 1px 0 0;
}
.handle.selected,
.handle:hover,
.handle:focus-visible {
  color: var(--human);
}
.handle:focus-visible {
  outline: 1px solid currentColor;
  outline-offset: -1px;
}
.handle.locked {
  cursor: default;
  color: var(--skill);
}
</style>
