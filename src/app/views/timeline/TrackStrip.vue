<!-- The mixer controls for one timeline lane. Changes are human transactions. -->
<script setup lang="ts">
import type { Transaction } from '../../../core/ops.ts';
import type { Track } from '../../../core/schema.ts';

const props = defineProps<{ track: Track; selected: boolean }>();
const emit = defineEmits<{ transaction: [tx: Transaction]; select: [] }>();
let volumeGesture: string | undefined;

function toggle(control: 'mute' | 'solo') {
  const enabled = !props.track[control];
  const action = enabled ? { mute: 'Mute', solo: 'Solo' } : { mute: 'Unmute', solo: 'Unsolo' };
  emit('transaction', {
    author: { kind: 'human' },
    label: `${action[control]} ${props.track.name}`,
    ops: [{ op: 'setTrack', track: props.track.id, [control]: enabled }],
  });
}

function startVolumeGesture() {
  volumeGesture ??= crypto.randomUUID();
}

function endVolumeGesture() {
  volumeGesture = undefined;
}

function setVolume(event: Event) {
  const volumeDb = (event.currentTarget as HTMLInputElement).valueAsNumber;
  emit('transaction', {
    author: { kind: 'human' },
    label: `Set ${props.track.name} volume`,
    gesture: volumeGesture,
    ops: [{ op: 'setTrack', track: props.track.id, volumeDb }],
  });
}
</script>

<template>
  <div class="track-strip">
    <div class="track-controls">
      <button
        type="button"
        class="track-name"
        :title="track.name"
        :aria-pressed="selected"
        @click="emit('select')"
      >
        {{ track.name }}
      </button>
      <button
        type="button"
        :aria-label="`Mute ${track.name}`"
        :title="`Mute ${track.name}`"
        :aria-pressed="track.mute"
        @click="toggle('mute')"
      >
        M
      </button>
      <button
        type="button"
        :aria-label="`Solo ${track.name}`"
        :title="`Solo ${track.name}`"
        :aria-pressed="track.solo"
        @click="toggle('solo')"
      >
        S
      </button>
    </div>
    <label class="track-volume">
      <input
        type="range"
        min="-60"
        max="12"
        step="0.5"
        :value="track.volumeDb"
        :aria-label="`${track.name} volume`"
        :aria-valuetext="`${track.volumeDb} dB`"
        @input="setVolume"
        @pointerdown="startVolumeGesture"
        @pointerup="endVolumeGesture"
        @pointercancel="endVolumeGesture"
        @keydown="startVolumeGesture"
        @keyup="endVolumeGesture"
        @blur="endVolumeGesture"
      />
      <span>{{ track.volumeDb > 0 ? '+' : '' }}{{ track.volumeDb }} dB</span>
    </label>
  </div>
</template>

<style scoped>
.track-strip {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: center;
  gap: 8px;
  min-width: 0;
  height: 100%;
  padding: 7px 12px;
  background: var(--bg);
}

.track-controls,
.track-volume {
  display: flex;
  align-items: center;
  gap: 4px;
}

.track-name {
  flex: 1;
  min-width: 0;
  padding: 0 4px;
  text-align: left;
  font: inherit;
  font-weight: 650;
  letter-spacing: normal;
  text-transform: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

button {
  flex: none;
  width: 23px;
  height: 23px;
  padding: 0;
  font: 600 11px var(--mono);
}

button[aria-pressed='true'] {
  border-color: var(--selected);
  background: var(--selected);
  color: var(--bg);
}

.track-volume {
  gap: 8px;
  color: var(--fg);
  font: 10px var(--mono);
  white-space: nowrap;
}

input {
  flex: 1;
  min-width: 0;
  height: 13px;
  margin: 0;
  accent-color: var(--fg);
  cursor: pointer;
}

.track-volume span {
  min-width: 5.5ch;
  text-align: right;
}
</style>
