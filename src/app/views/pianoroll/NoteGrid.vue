<!-- The ruler, audition keyboard and note editor share one pitch and time grid.
     Edits are absolute patches from the start of the current pointer gesture. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { NotePatch, Transaction } from '../../../core/ops.ts';
import type { Meter, Note, NoteRegion } from '../../../core/schema.ts';
import { barTicks, beatTicks, formatPosition, pitchName } from '../../../core/time.ts';
import type { TimeRange } from './timeRange.ts';
import { displaySpan, movePatches, newNote, resizePatches } from './grid.ts';

const props = defineProps<{
  region: NoteRegion;
  meter: Meter;
  selection: string[];
  mode: 'written' | 'played';
  snap: number;
  tool: 'draw' | 'select';
  timeRange: TimeRange;
}>();
const emit = defineEmits<{
  select: [ids: string[]];
  dragging: [active: boolean];
  transaction: [tx: Transaction];
  audition: [event: { pitch: number; velocity: number; on: boolean }];
}>();
const rowHeight = 19;
const pitches = Array.from({ length: 128 }, (_, index) => 127 - index);
const viewport = ref<HTMLDivElement>();
const matrix = ref<HTMLDivElement>();
const readOnly = computed(() => props.region.source.kind === 'skill');
const selected = computed(() => new Set(props.selection));
const beats = computed(() => {
  const beat = beatTicks(props.meter);
  const bar = barTicks(props.meter);
  const markers = [];
  const origin = props.region.start;
  // The area outside the region shows performance offsets. Keep beat marks on
  // the song's grid and label negative pickup time with the preceding beat.
  const from = origin + props.timeRange.start;
  const to = origin + props.timeRange.end;
  // Very distant offsets need a coarser ruler than individual beats.
  const stride = to - from > 2048 * beat ? bar * Math.ceil((to - from) / (2048 * bar)) : beat;
  for (let at = Math.ceil(from / stride) * stride; at < to; at += stride) {
    const measure = at % bar === 0;
    const label = measure
      ? String(Math.floor(at / bar) + 1).padStart(2, '0')
      : String((((at % bar) + bar) % bar) / beat + 1);
    markers.push({ tick: at - origin, measure, label });
  }
  return markers;
});
const notes = computed(() =>
  props.region.notes.map((note) => ({ note, ...displaySpan(note, props.mode) })),
);
const widthPercent = (ticks: number) =>
  `${(ticks / (props.timeRange.end - props.timeRange.start)) * 100}%`;
const percent = (tick: number) => widthPercent(tick - props.timeRange.start);
const top = (pitch: number) => (127 - pitch) * rowHeight;
let pendingCenter: ResizeObserver | undefined;
function centerPitch() {
  const el = viewport.value;
  if (!el) return;
  // A score-part change can mount this grid while the piano roll is hidden.
  if (el.clientHeight === 0) {
    pendingCenter ??= new ResizeObserver(centerPitch);
    pendingCenter.observe(el);
    return;
  }
  pendingCenter?.disconnect();
  pendingCenter = undefined;
  const notes = props.region.notes;
  let low = 127;
  let high = 0;
  for (const note of notes) {
    low = Math.min(low, note.pitch);
    high = Math.max(high, note.pitch);
  }
  const center = notes.length ? (low + high) / 2 : 60;
  el.scrollTop = top(center) + rowHeight / 2 - el.clientHeight / 2;
}

interface Point {
  tick: number;
  pitch: number;
}
interface EditDrag {
  action: 'move' | 'resize' | 'offset';
  notes: Note[];
  anchor: Note;
}
interface SelectionDrag {
  action: 'select';
  previous: string[];
}
interface DrawDrag {
  action: 'draw';
}
type Drag = (EditDrag | DrawDrag | SelectionDrag) & {
  pointer: number;
  gesture: string;
  origin: Point;
  current: Point;
};
const drag = shallowRef<Drag>();
watch(
  () => !!drag.value,
  (active) => emit('dragging', active),
  { flush: 'sync' },
);
function point(event: PointerEvent): Point {
  const rect = matrix.value!.getBoundingClientRect();
  return {
    tick:
      props.timeRange.start +
      Math.round(
        ((event.clientX - rect.left) / rect.width) * (props.timeRange.end - props.timeRange.start),
      ),
    pitch: Math.max(0, Math.min(127, 127 - Math.floor((event.clientY - rect.top) / rowHeight))),
  };
}
const draft = computed(() => {
  const d = drag.value;
  return d?.action === 'draw'
    ? newNote(
        d.origin.pitch,
        d.origin.tick,
        d.current.tick,
        props.snap,
        props.region.length,
        props.region.start,
      )
    : null;
});
const box = computed(() => {
  const d = drag.value;
  if (d?.action !== 'select') return null;
  return {
    left: percent(Math.min(d.origin.tick, d.current.tick)),
    width: widthPercent(Math.abs(d.current.tick - d.origin.tick)),
    top: `${top(Math.max(d.origin.pitch, d.current.pitch))}px`,
    height: `${(Math.abs(d.origin.pitch - d.current.pitch) + 1) * rowHeight}px`,
  };
});
function start(event: PointerEvent) {
  if (event.button !== 0 || drag.value || !matrix.value) return;
  matrix.value.focus({ preventScroll: true });
  const el = event.target as HTMLElement;
  const id = el.closest<HTMLElement>('[data-note-id]')?.dataset.noteId;
  const anchor = props.region.notes.find((note) => note.id === id);
  const origin = point(event);
  const common = {
    pointer: event.pointerId,
    gesture: crypto.randomUUID(),
    origin,
    current: origin,
  };
  if (anchor) {
    let ids = props.selection;
    if (event.shiftKey && selected.value.has(anchor.id)) {
      emit(
        'select',
        ids.filter((note) => note !== anchor.id),
      );
      return;
    }
    if (!selected.value.has(anchor.id)) {
      ids = event.shiftKey ? [...ids, anchor.id] : [anchor.id];
      emit('select', ids);
    }
    if (readOnly.value) return;
    const action = event.altKey ? 'offset' : el.closest('[data-resize]') ? 'resize' : 'move';
    drag.value = {
      ...common,
      action,
      anchor,
      notes: props.region.notes.filter((note) => ids.includes(note.id)),
    };
  } else if (event.shiftKey || props.tool === 'select' || readOnly.value) {
    const previous = event.shiftKey ? props.selection : [];
    drag.value = { ...common, action: 'select', previous };
    if (!event.shiftKey) emit('select', []);
  } else {
    if (origin.tick < 0 || origin.tick >= props.region.length) return;
    drag.value = { ...common, action: 'draw' };
  }
  matrix.value.setPointerCapture(event.pointerId);
}
function edit(d: Drag & EditDrag, to: Point) {
  if (readOnly.value) return;
  const delta = to.tick - d.origin.tick;
  let patches: NotePatch[];
  if (d.action === 'offset') {
    patches = d.notes.map((note) => ({ id: note.id, startOffset: note.startOffset + delta }));
  } else if (d.action === 'move') {
    patches = movePatches(
      d.notes,
      d.anchor,
      delta,
      to.pitch - d.origin.pitch,
      props.snap,
      props.region.length,
      props.region.start,
    );
  } else {
    patches = resizePatches(
      d.notes,
      d.anchor,
      delta,
      props.snap,
      props.region.length,
      props.region.start,
    );
  }
  const modified = patches.filter((patch) => {
    const note = props.region.notes.find((note) => note.id === patch.id);
    if (!note) return false;
    return (Object.keys(patch) as (keyof NotePatch)[]).some(
      (key) => (patch[key] ?? undefined) !== note[key],
    );
  });
  if (modified.length)
    emit('transaction', {
      ops: [{ op: 'setNotes', region: props.region.id, notes: modified }],
      author: { kind: 'human' },
      label:
        d.action === 'offset'
          ? 'Adjust played timing'
          : d.action === 'resize'
            ? 'Resize notes'
            : 'Move notes',
      gesture: d.gesture,
    });
}
function move(event: PointerEvent) {
  const d = drag.value;
  if (!d || d.pointer !== event.pointerId) return;
  const current = point(event);
  if (current.tick === d.current.tick && current.pitch === d.current.pitch) return;
  drag.value = { ...d, current };
  if (d.action === 'select') {
    const ids = new Set(d.previous);
    const t0 = Math.min(d.origin.tick, current.tick),
      t1 = Math.max(d.origin.tick, current.tick);
    const p0 = Math.min(d.origin.pitch, current.pitch),
      p1 = Math.max(d.origin.pitch, current.pitch);
    for (const { note, start, length } of notes.value) {
      if (note.pitch >= p0 && note.pitch <= p1 && start <= t1 && start + length > t0)
        ids.add(note.id);
    }
    emit('select', [...ids]);
  } else if (d.action !== 'draw') {
    edit(d, current);
  }
}
function finish(event: PointerEvent) {
  if (drag.value?.pointer !== event.pointerId) return;
  move(event);
  const d = drag.value;
  if (d.action === 'draw' && draft.value && !readOnly.value)
    emit('transaction', {
      author: { kind: 'human' },
      label: 'Add note',
      gesture: d.gesture,
      ops: [{ op: 'addNotes', region: props.region.id, notes: [draft.value] }],
    });
  drag.value = undefined;
}
function cancel(event: PointerEvent) {
  if (drag.value?.pointer === event.pointerId) drag.value = undefined;
}
function removeSelection(event: KeyboardEvent) {
  if (!['Delete', 'Backspace'].includes(event.key) || readOnly.value) return;
  event.preventDefault();
  event.stopPropagation();
  const ids = props.region.notes
    .filter((note) => selected.value.has(note.id))
    .map((note) => note.id);
  if (!ids.length) return;
  emit('transaction', {
    author: { kind: 'human' },
    label: 'Delete notes',
    ops: [{ op: 'removeNotes', region: props.region.id, notes: ids }],
  });
  emit(
    'select',
    props.selection.filter((id) => !ids.includes(id)),
  );
}

const sounding = ref<number | null>(null);
function release() {
  if (sounding.value === null) return;
  emit('audition', { pitch: sounding.value, velocity: 80, on: false });
  sounding.value = null;
}
function press(pitch: number) {
  if (sounding.value === pitch) return;
  release();
  sounding.value = pitch;
  emit('audition', { pitch, velocity: 80, on: true });
}
function pressPointer(event: PointerEvent, pitch: number) {
  if (event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  press(pitch);
}
function reset() {
  release();
  drag.value = undefined;
}
onMounted(() => {
  centerPitch();
  window.addEventListener('blur', reset);
});
watch(
  () => props.region.id,
  () => {
    reset();
    centerPitch();
  },
  { flush: 'post' },
);
watch(() => props.mode, reset);
onBeforeUnmount(() => {
  pendingCenter?.disconnect();
  reset();
  window.removeEventListener('blur', reset);
});
</script>

<template>
  <div class="note-grid" :style="{ '--row-height': rowHeight + 'px' }">
    <div class="ruler">
      <span class="pitch-heading">Pitch</span>
      <div class="ruler-time" aria-label="Bar and beat ruler">
        <span
          v-for="beat in beats"
          :key="beat.tick"
          :class="['ruler-mark', { measure: beat.measure }]"
          :style="{ left: percent(beat.tick) }"
          :data-tick="beat.tick"
          >{{ beat.label }}</span
        >
      </div>
    </div>
    <div ref="viewport" class="pitch-viewport">
      <div class="rows">
        <div class="keys" aria-label="Piano keyboard">
          <button
            v-for="pitch in pitches"
            :key="pitch"
            type="button"
            class="piano-key"
            :class="{
              accidental: pitchName(pitch).includes('#'),
              tonic: pitch % 12 === 0,
              sounding: sounding === pitch,
            }"
            :aria-label="'Audition ' + pitchName(pitch)"
            :data-pitch="pitch"
            :title="pitchName(pitch)"
            @pointerdown.prevent="pressPointer($event, pitch)"
            @pointerup="release"
            @pointercancel="release"
            @lostpointercapture="release"
            @keydown.space.prevent="press(pitch)"
            @keyup.space.prevent="release"
            @keydown.enter.prevent="press(pitch)"
            @keyup.enter.prevent="release"
            @blur="release"
          >
            <span>{{ pitchName(pitch) }}</span>
          </button>
        </div>
        <div
          ref="matrix"
          class="note-matrix"
          :class="{ pencil: tool === 'draw' && !readOnly }"
          aria-label="Note grid"
          role="group"
          tabindex="0"
          @pointerdown.prevent="start"
          @pointermove="move"
          @pointerup="finish"
          @pointercancel="cancel"
          @lostpointercapture="cancel"
          @keydown="removeSelection"
        >
          <div
            v-for="pitch in pitches"
            :key="pitch"
            class="pitch-row"
            :class="{ dark: pitchName(pitch).includes('#'), octave: pitch % 12 === 0 }"
          ></div>
          <div
            v-if="timeRange.start < 0"
            class="outside before"
            :style="{ width: percent(0) }"
            title="Before region start"
          ></div>
          <div
            v-if="timeRange.end > region.length"
            class="outside after"
            :style="{ left: percent(region.length) }"
            title="After region end"
          ></div>
          <div
            v-for="beat in beats"
            :key="beat.tick"
            class="beat-line"
            :class="{ measure: beat.measure }"
            :style="{ left: percent(beat.tick) }"
          ></div>
          <div
            v-for="{ note, start, length } in notes"
            :key="note.id"
            class="note"
            :class="{ selected: selected.has(note.id), skill: readOnly }"
            :data-note-id="note.id"
            :title="`${note.spelling ?? pitchName(note.pitch)} · Written ${formatPosition(region.start + note.start, meter)} · Played ${formatPosition(region.start + note.start + note.startOffset, meter)} · Velocity ${note.velocity}`"
            :style="{
              top: top(note.pitch) + 3 + 'px',
              left: percent(start),
              width: widthPercent(length),
            }"
          >
            <span class="note-name">{{ note.spelling ?? pitchName(note.pitch) }}</span>
            <i v-if="!readOnly" class="handle" data-resize></i>
          </div>
          <template v-if="mode === 'played'">
            <template v-for="note in region.notes" :key="note.id">
              <i
                v-if="note.startOffset"
                class="written-mark"
                :data-written-id="note.id"
                :style="{ left: percent(note.start), top: top(note.pitch) + 'px' }"
              ></i>
              <i
                v-if="note.lengthOffset"
                class="written-mark end-mark"
                :style="{ left: percent(note.start + note.length), top: top(note.pitch) + 'px' }"
              ></i>
            </template>
          </template>
          <div
            v-if="draft"
            class="note draft"
            :style="{
              top: top(draft.pitch) + 3 + 'px',
              left: percent(draft.start),
              width: widthPercent(draft.length),
            }"
          >
            {{ pitchName(draft.pitch) }}
          </div>
          <div v-if="box" class="selection-box" :style="box"></div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.note-grid {
  --keys: var(--piano-key-width, 64px);
  font-family: var(--mono);
}
.ruler,
.rows {
  display: grid;
  grid-template-columns: var(--keys) minmax(0, 1fr);
}
.ruler {
  height: 30px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}
.pitch-heading {
  display: flex;
  justify-content: center;
  align-items: center;
  font-size: 10px;
  color: var(--muted);
  border-right: 1px solid var(--line);
}
.ruler-time,
.note-matrix {
  position: relative;
  overflow: hidden;
}
.ruler-mark {
  position: absolute;
  bottom: 0;
  padding: 0 0 4px 5px;
  font-size: 9px;
  line-height: 1;
  color: var(--muted);
  border-left: 1px solid var(--line);
}
.ruler-mark.measure {
  padding-top: 6px;
  font-weight: 700;
  font-size: 11px;
  color: var(--fg);
  border-color: var(--muted);
}
.pitch-viewport {
  overflow-y: auto;
  overflow-x: hidden;
  height: var(--note-grid-height, clamp(290px, 49vh, 450px));
  scrollbar-width: none;
}
.pitch-viewport::-webkit-scrollbar {
  display: none;
}
.keys {
  border-right: 1px solid var(--muted);
}
.piano-key {
  position: relative;
  display: flex;
  width: 100%;
  height: var(--row-height);
  justify-content: flex-end;
  align-items: center;
  border: 0;
  border-radius: 0;
  border-bottom: 1px solid var(--line);
  background: var(--key-white, var(--bg));
  color: var(--key-label, var(--muted));
  padding: 0 5px;
  font: 9px var(--mono);
  touch-action: pan-y;
}
.piano-key.accidental::before {
  /* A look can keep the keyboard light on a dark display. */
  content: '';
  position: absolute;
  inset: 0 24px 1px 0;
  background: var(--key-black, var(--fg));
  border-radius: 0 2px 2px 0;
}
.piano-key.accidental span {
  font-size: 8px;
}
.piano-key.tonic {
  font-weight: 700;
  color: var(--key-ink, var(--fg));
  border-bottom-color: var(--muted);
}
.piano-key.sounding,
.piano-key.sounding::before {
  background: var(--human);
  color: var(--bg);
}
.note-matrix {
  background: var(--bg);
  touch-action: none;
  outline-offset: -1px;
}
.note-matrix.pencil {
  cursor: crosshair;
}
.pitch-row {
  height: var(--row-height);
  border-bottom: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
}
.pitch-row.dark {
  background: var(--panel);
}
.pitch-row.octave,
.beat-line.measure {
  border-color: color-mix(in srgb, var(--muted) 65%, var(--line));
}
.outside {
  position: absolute;
  inset-block: 0;
  pointer-events: none;
  background: color-mix(in srgb, var(--muted) 11%, transparent);
}
.outside.before {
  left: 0;
  border-right: 1px dashed var(--muted);
}
.outside.after {
  right: 0;
  border-left: 1px dashed var(--muted);
}
.beat-line {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px solid var(--line);
  pointer-events: none;
}
.note {
  position: absolute;
  display: flex;
  align-items: center;
  height: calc(var(--row-height) - 6px);
  min-width: 2px;
  border-radius: 2px;
  background: var(--human);
  color: white;
  cursor: grab;
  font: 9px var(--mono);
}
.note:active {
  cursor: grabbing;
}
.note-name {
  display: block;
  padding: 0 4px;
  overflow: hidden;
  white-space: nowrap;
}
.note.selected {
  box-shadow: 0 0 0 2px var(--selected);
  z-index: 1;
}
.note.skill {
  background: var(--skill);
  cursor: default;
}
.handle {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: min(7px, 30%);
  cursor: ew-resize;
}
.note:hover .handle {
  border-right: 2px solid var(--fg);
}
.written-mark {
  position: absolute;
  height: var(--row-height);
  border-left: 1px solid var(--fg);
  pointer-events: none;
  z-index: 2;
}
.end-mark {
  border-color: var(--muted);
}
.draft,
.selection-box {
  pointer-events: none;
}
.draft {
  padding-left: 4px;
  opacity: 0.65;
}
.selection-box {
  position: absolute;
  background: color-mix(in srgb, var(--human) 12%, transparent);
  border: 1px solid var(--human);
  z-index: 3;
}
</style>
