<!-- Toggle pitch classes independently to build a chord or scale. -->
<script setup lang="ts">
import { pitchName } from '../../core/time.ts';
import type { PitchSetControl as Spec } from '../kit.ts';

const props = defineProps<{ control: Spec; value: number[] }>();
const emit = defineEmits<{ change: [value: number[], options: { live: boolean }] }>();
const names = Array.from({ length: 12 }, (_, index) => pitchName(60 + index).slice(0, -1));

function toggle(pitch: number) {
  const next = props.value.includes(pitch)
    ? props.value.filter((current) => current !== pitch)
    : [...props.value, pitch].sort((a, b) => a - b);
  emit('change', next, { live: false });
}
</script>

<template>
  <div class="pitch-set" role="group" :aria-label="control.label">
    <button
      v-for="(name, pitch) in names"
      :key="pitch"
      type="button"
      :aria-pressed="value.includes(pitch)"
      @click="toggle(pitch)"
    >
      {{ name }}
    </button>
  </div>
</template>

<style scoped>
.pitch-set {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}
button {
  min-width: 1.8rem;
  padding: 0.3rem 0.4rem;
  font: 0.85em var(--mono);
}
button[aria-pressed='true'] {
  background: var(--selected);
  border-color: var(--selected);
  color: var(--bg);
}
</style>
