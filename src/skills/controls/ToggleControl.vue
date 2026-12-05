<!-- A keyboard-operable switch for a boolean skill value. -->
<script setup lang="ts">
import type { ToggleControl as Spec } from '../kit.ts';

defineProps<{ control: Spec; value: boolean }>();
const emit = defineEmits<{ change: [value: boolean, options: { live: boolean }] }>();
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-label="control.label"
    :aria-checked="value"
    @click="emit('change', !value, { live: false })"
  >
    <span class="track" aria-hidden="true"></span>{{ value ? 'On' : 'Off' }}
  </button>
</template>

<style scoped>
button {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 1.75rem;
  padding: 0;
  border: 0;
  background: transparent;
}
.track {
  display: inline-flex;
  align-items: center;
  width: 2rem;
  height: 1.125rem;
  padding: 2px;
  border: 1px solid var(--muted);
  border-radius: 1rem;
  color: var(--muted);
}
.track::after {
  content: '';
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 50%;
  background: currentColor;
}
button[aria-checked='true'] .track {
  justify-content: flex-end;
  border-color: var(--selected);
  color: var(--bg);
  background: var(--selected);
}
</style>
