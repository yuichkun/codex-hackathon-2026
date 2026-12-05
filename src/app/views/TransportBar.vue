<script setup lang="ts">
// Transport controls read the current session and send intents to their parent.
// Only uncommitted input text is local, so a moving playhead never interrupts typing.
import { computed, ref } from 'vue';
import type { HistoryStep, Transaction } from '../../core/ops.ts';
import type { Project, Session, Ticks } from '../../core/schema.ts';
import { barTicks, beatTicks, formatPosition } from '../../core/time.ts';

const props = defineProps<{
  project: Project;
  session: Session;
  engine: 'native' | 'fake' | null;
  history: readonly HistoryStep[];
  canUndo: boolean;
  canRedo: boolean;
}>();

const emit = defineEmits<{
  play: [];
  stop: [];
  record: [on: boolean];
  seek: [ticks: Ticks];
  transaction: [tx: Transaction];
  undo: [];
  redo: [];
  save: [];
}>();

const position = computed(() => formatPosition(props.session.playhead, props.project.meter));
const positionDraft = ref<string | null>(null);
const tempoDraft = ref<string | null>(null);
const lastChange = computed(() => props.history.at(-1));
const engineLabels = { native: 'Native VST', fake: 'Web Audio' };

function focusPosition(event: FocusEvent) {
  positionDraft.value = position.value;
  (event.currentTarget as HTMLInputElement).select();
}

function seek(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const match = /^(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/.exec(input.value.trim());
  if (!match) return;
  const bar = Number(match[1]);
  const beat = Number(match[2] ?? 1);
  const tick = Number(match[3] ?? 0);
  const meter = props.project.meter;
  const beatLength = beatTicks(meter);
  const ticks = (bar - 1) * barTicks(meter) + (beat - 1) * beatLength + tick;
  if (
    bar >= 1 &&
    beat >= 1 &&
    beat <= meter.numerator &&
    tick < beatLength &&
    Number.isSafeInteger(ticks)
  ) {
    emit('seek', ticks);
  }
}

function changeTempo(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const bpm = input.valueAsNumber;
  input.value = String(props.project.tempoBpm);
  if (bpm >= 20 && bpm <= 400 && bpm !== props.project.tempoBpm) {
    emit('transaction', {
      author: { kind: 'human' },
      label: `Set tempo to ${bpm} BPM`,
      ops: [{ op: 'setProject', tempoBpm: bpm }],
    });
  }
}

function toggleLoop() {
  const enabled = !props.project.loop.enabled;
  emit('transaction', {
    author: { kind: 'human' },
    label: enabled ? 'Enable loop' : 'Disable loop',
    ops: [{ op: 'setProject', loop: { enabled } }],
  });
}
</script>

<template>
  <section class="transport-bar" aria-label="Transport">
    <div class="buttons playback" role="group" aria-label="Playback">
      <button
        type="button"
        aria-label="Play"
        title="Play"
        :aria-pressed="session.playing"
        @click="emit('play')"
      >
        <span class="play-symbol" />
      </button>
      <button type="button" aria-label="Stop" title="Stop" @click="emit('stop')">
        <span class="stop-symbol" />
      </button>
      <button
        type="button"
        aria-label="Record"
        title="Record"
        :aria-pressed="session.recording"
        @click="emit('record', !session.recording)"
      >
        <span class="record-symbol" />
      </button>
    </div>
    <!-- Where a take lands and how it snaps, supplied by the parent. -->
    <slot name="record" />
    <div class="readouts">
      <label class="field position">
        <span>Position</span>
        <input
          aria-label="Position"
          title="Bar.beat.tick"
          type="text"
          spellcheck="false"
          :value="positionDraft ?? position"
          @focus="focusPosition"
          @input="positionDraft = ($event.target as HTMLInputElement).value"
          @change="seek"
          @blur="positionDraft = null"
          @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
        />
      </label>
      <label class="field tempo">
        <span>Tempo</span>
        <span class="tempo-value"
          ><input
            aria-label="Tempo"
            type="number"
            min="20"
            max="400"
            step="any"
            :value="tempoDraft ?? project.tempoBpm"
            @input="tempoDraft = ($event.target as HTMLInputElement).value"
            @change="changeTempo"
            @blur="tempoDraft = null"
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
          /><small>BPM</small></span
        >
      </label>
      <div class="field meter">
        <span>Meter</span
        ><strong>{{ project.meter.numerator }}/{{ project.meter.denominator }}</strong>
      </div>
    </div>
    <button type="button" class="loop" :aria-pressed="project.loop.enabled" @click="toggleLoop">
      Loop
    </button>
    <div class="engine field">
      <span>Engine</span><strong>{{ engine ? engineLabels[engine] : 'Offline' }}</strong>
    </div>
    <div
      class="latest"
      :data-author="lastChange?.author.kind"
      :title="lastChange?.label"
      aria-label="Last change"
    >
      <template v-if="lastChange"
        ><b>{{
          lastChange.author.kind === 'ai' ? lastChange.author.agent : lastChange.author.kind
        }}</b
        ><span>{{ lastChange.label }}</span></template
      >
      <span v-else>No changes yet</span>
    </div>
    <div class="buttons actions" role="group" aria-label="Project actions">
      <button type="button" :disabled="!canUndo" @click="emit('undo')">Undo</button>
      <button type="button" :disabled="!canRedo" @click="emit('redo')">Redo</button>
      <button type="button" class="save" @click="emit('save')">Save</button>
    </div>
  </section>
</template>

<style scoped>
.transport-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  min-height: 48px;
  padding: 6px 12px;
  border-block: 1px solid var(--line);
  background: var(--bg);
  color: var(--fg);
  font: 13px var(--font);
}
.buttons,
.readouts,
.tempo-value {
  display: flex;
  align-items: center;
}
.buttons {
  gap: 3px;
}
.transport-bar button {
  min-height: 30px;
  font-weight: 600;
}
.transport-bar :focus-visible {
  outline: 2px solid var(--human);
  outline-offset: 1px;
}
.playback button {
  display: grid;
  place-items: center;
  width: 32px;
  padding: 0;
}
.playback button[aria-pressed='true'],
.loop[aria-pressed='true'],
.save {
  background: var(--fg);
  color: var(--bg);
  border-color: var(--fg);
}
.play-symbol {
  width: 0;
  height: 0;
  border-block: 5px solid transparent;
  border-left: 8px solid currentColor;
}
.stop-symbol,
.record-symbol {
  width: 9px;
  height: 9px;
  background: currentColor;
}
.record-symbol {
  border-radius: 50%;
  color: var(--playing);
}
.playback button[aria-label='Record'][aria-pressed='true'] {
  background: var(--playing);
  border-color: var(--playing);
}
button[aria-pressed='true'] .record-symbol {
  color: var(--bg);
}
.readouts {
  background: var(--panel);
  border-radius: var(--radius);
}
.field {
  display: grid;
  align-content: center;
  gap: 1px;
  padding: 2px 10px;
  white-space: nowrap;
}
.field > span:first-child {
  color: var(--muted);
  font: 600 9px/1.1 var(--font);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.field input,
.field strong {
  color: var(--fg);
  font: 600 14px/1.2 var(--mono);
}
.field input {
  background: transparent;
  border: none;
  padding: 0;
  border-radius: 2px;
}
.field input:focus {
  background: var(--bg);
}
.position input {
  width: 11ch;
}
.tempo input {
  width: 6ch;
  appearance: textfield;
}
.tempo input::-webkit-inner-spin-button {
  appearance: none;
}
.tempo-value {
  gap: 2px;
}
.tempo-value small {
  color: var(--muted);
  font-size: 9px;
}
.readouts .field + .field {
  border-left: 1px solid var(--line);
}
.engine {
  padding-inline: 0;
}
.engine strong {
  font: 600 12px/1.4 var(--font);
}
.latest {
  flex: 1 1 100px;
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  color: var(--muted);
}
.latest b {
  font-size: 10px;
  text-transform: uppercase;
}
.latest span,
.latest b {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.latest[data-author='human'] b {
  color: var(--human);
}
.latest[data-author='ai'] b {
  color: var(--ai);
}
.latest[data-author='skill'] b {
  color: var(--skill);
}
.actions {
  margin-left: auto;
}
.actions button:disabled {
  color: var(--muted);
  opacity: 0.6;
  cursor: default;
  border-color: var(--line);
}
</style>
