<!-- Edits one note region through transactions. Selection belongs to the shared session. -->
<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import type { Transaction } from '../../core/ops.ts';
import { PPQ, type Project, type NoteRegion, type Session } from '../../core/schema.ts';
import { formatPosition, pitchName, ticksToQuarters } from '../../core/time.ts';
import { pianoRollRange, type TimeRange } from './pianoroll/timeRange.ts';
import NoteGrid from './pianoroll/NoteGrid.vue';
import VelocityLane from './pianoroll/VelocityLane.vue';

const props = defineProps<{ project: Project; region: NoteRegion; session: Session }>();
const emit = defineEmits<{
  transaction: [tx: Transaction];
  session: [patch: Partial<Session>];
  audition: [event: { pitch: number; velocity: number; on: boolean }];
}>();

const tool = ref<'draw' | 'select'>('draw');
const mode = ref<'written' | 'played'>('played');
const snap = ref(PPQ / 4);
// A changing performance offset must not rescale the ruler under a held pointer.
const heldRange = shallowRef<TimeRange>();
const timeRange = computed(() => heldRange.value ?? pianoRollRange(props.region, mode.value));
function setGridDragging(dragging: boolean) {
  heldRange.value = dragging ? timeRange.value : undefined;
}
const selected = computed(() =>
  props.region.notes.filter((n) => props.session.selection.notes.includes(n.id)),
);
const singleNote = computed(() => (selected.value.length === 1 ? selected.value[0] : undefined));
const track = computed(() =>
  props.project.tracks.find((t) => t.regions.some((r) => r.id === props.region.id)),
);
const readOnly = computed(() => props.region.source.kind === 'skill');
const snaps = [
  { label: '1/4', ticks: PPQ },
  { label: '1/8', ticks: PPQ / 2 },
  { label: '1/16', ticks: PPQ / 4 },
  { label: '1/8 triplet', ticks: PPQ / 3 },
];

function select(notes: string[]) {
  emit('session', { selection: { ...props.session.selection, notes } });
}

function edit(tx: Transaction) {
  if (!readOnly.value) emit('transaction', tx);
}

function remove() {
  if (readOnly.value || !selected.value.length) return;
  edit({
    author: { kind: 'human' },
    label: 'Delete notes',
    ops: [{ op: 'removeNotes', region: props.region.id, notes: selected.value.map((n) => n.id) }],
  });
  select([]);
}

function detach() {
  if (readOnly.value)
    emit('transaction', {
      author: { kind: 'human' },
      label: 'Detach skill',
      ops: [{ op: 'detachSkill', region: props.region.id }],
    });
}
</script>

<template>
  <section class="roll" aria-label="Piano roll">
    <header class="title-row">
      <div>
        <div class="context">Piano roll <span aria-hidden="true">/</span> {{ track?.name }}</div>
        <h2>{{ region.name ?? region.id }}</h2>
      </div>
      <div class="timing">
        <span>{{ project.meter.numerator }}/{{ project.meter.denominator }}</span>
        <span>{{ project.tempoBpm }} <small>BPM</small></span>
      </div>
    </header>
    <div v-if="region.source.kind === 'skill'" class="skill">
      <span>Made by skill "{{ region.source.skill }}" ·</span>
      <button type="button" @click="detach">Detach to edit</button>
    </div>
    <div class="toolbar">
      <div class="tools" role="group" aria-label="Editing tools">
        <div class="segments">
          <button
            type="button"
            :aria-pressed="tool === 'draw' && !readOnly"
            :disabled="readOnly"
            title="Draw notes"
            @click="tool = 'draw'"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m3 10 7.5-7.5 3 3L6 13l-4 1zM9.5 3.5l3 3" />
            </svg>
            Draw
          </button>
          <button
            type="button"
            :aria-pressed="tool === 'select' || readOnly"
            title="Select notes"
            @click="tool = 'select'"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4" />
            </svg>
            Select
          </button>
        </div>
        <button
          type="button"
          class="delete"
          :disabled="readOnly || !selected.length"
          @click="remove"
        >
          Delete
        </button>
        <label
          >Snap
          <select v-model="snap" :disabled="readOnly" aria-label="Snap">
            <option v-for="option in snaps" :key="option.ticks" :value="option.ticks">
              {{ option.label }}
            </option>
          </select>
        </label>
      </div>
      <div class="segments" role="group" aria-label="Note timing">
        <button type="button" :aria-pressed="mode === 'written'" @click="mode = 'written'">
          Written
        </button>
        <button type="button" :aria-pressed="mode === 'played'" @click="mode = 'played'">
          Played
        </button>
      </div>
    </div>
    <div class="scroll">
      <div :style="{ minWidth: 64 + ticksToQuarters(timeRange.end - timeRange.start) * 46 + 'px' }">
        <NoteGrid
          :key="region.id"
          :region="region"
          :selection="session.selection.notes"
          :mode="mode"
          :time-range="timeRange"
          :meter="project.meter"
          :snap="snap"
          :tool="readOnly ? 'select' : tool"
          @transaction="edit"
          @select="select"
          @audition="emit('audition', $event)"
          @dragging="setGridDragging"
        />
        <VelocityLane
          :key="region.id + '-velocity'"
          :region="region"
          :selection="session.selection.notes"
          :mode="mode"
          :time-range="timeRange"
          @transaction="edit"
          @select="select"
        />
      </div>
    </div>
    <footer>
      <span v-if="singleNote" class="note-info">
        <strong>{{ singleNote.spelling ?? pitchName(singleNote.pitch) }}</strong>
        <span>Written {{ formatPosition(region.start + singleNote.start, project.meter) }}</span>
        <span
          >Offset {{ singleNote.startOffset > 0 ? '+' : ''
          }}{{ singleNote.startOffset }} ticks</span
        >
        <span>Velocity {{ singleNote.velocity }}</span>
      </span>
      <span v-else>{{
        selected.length ? selected.length + ' selected' : region.notes.length + ' notes'
      }}</span>
      <span v-if="!readOnly" class="hint"
        >Shift to extend selection <span>·</span> Alt-drag to adjust timing</span
      >
    </footer>
  </section>
</template>

<style scoped>
.roll {
  --piano-key-width: 64px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  color: var(--fg);
}
.title-row,
.toolbar,
footer,
.tools,
.timing,
.note-info,
.skill {
  display: flex;
  align-items: center;
}
.title-row,
.toolbar,
footer {
  justify-content: space-between;
  gap: 12px;
}
.title-row {
  padding: 20px 22px 17px;
  border-bottom: 1px solid var(--line);
}
.context {
  color: var(--muted);
  font-size: 12px;
  font-weight: 550;
}
.context span,
.hint span {
  margin: 0 6px;
}
h2 {
  margin: 4px 0 0;
  font-size: 26px;
  letter-spacing: -0.045em;
  line-height: 1.1;
}
.timing {
  font: 500 14px var(--mono);
  gap: 14px;
}
.timing span + span {
  border-left: 1px solid var(--line);
  padding-left: 14px;
}
.timing small {
  font-size: 10px;
  color: var(--muted);
}
.toolbar {
  padding: 10px 16px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--line);
}
.tools {
  gap: 10px;
  flex-wrap: wrap;
}
button,
select {
  min-height: 30px;
}
button:disabled,
select:disabled {
  opacity: 0.45;
  cursor: default;
}
.segments {
  display: inline-flex;
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.segments button {
  border: 0;
  border-radius: 0;
  display: inline-flex;
  gap: 6px;
  align-items: center;
}
.segments button:first-child {
  border-radius: 3px 0 0 3px;
}
.segments button:last-child {
  border-radius: 0 3px 3px 0;
}
.segments button[aria-pressed='true']:enabled {
  background: var(--selected);
  color: var(--bg);
}
.segments button:hover:not(:disabled):not([aria-pressed='true']) {
  background: var(--panel);
}
svg {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
}
label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--muted);
}
select {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
  color: var(--fg);
  padding: 0 7px;
  font: inherit;
}
.scroll {
  overflow-x: auto;
}
footer {
  min-height: 42px;
  flex-wrap: wrap;
  padding: 9px 16px;
  font-size: 12px;
  border-top: 1px solid var(--line);
}
.note-info {
  gap: 12px;
  flex-wrap: wrap;
}
.hint {
  color: var(--muted);
}
.skill {
  gap: 4px;
  padding: 7px 16px;
  color: var(--skill);
  background: color-mix(in srgb, var(--skill) 7%, var(--bg));
}
.skill button {
  color: inherit;
  background: transparent;
  border: none;
  text-decoration: underline;
  padding: 0 3px;
}
@media (max-width: 550px) {
  .title-row {
    padding: 15px 12px;
  }
  .toolbar,
  footer {
    padding-inline: 10px;
  }
}
</style>
