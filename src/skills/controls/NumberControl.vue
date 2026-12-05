<!-- A bounded slider previews each movement and commits once when the gesture ends. -->
<script setup lang="ts">
import type { NumberControl as Spec } from '../kit.ts';

defineProps<{ control: Spec; value: number }>();
const emit = defineEmits<{ change: [value: number, options: { live: boolean }] }>();
let pending: number | undefined;

function preview(event: Event) {
  pending = (event.currentTarget as HTMLInputElement).valueAsNumber;
  emit('change', pending, { live: true });
}

function commit() {
  if (pending === undefined) return;
  const value = pending;
  pending = undefined;
  emit('change', value, { live: false });
}

defineExpose({ finishGesture: commit });
</script>

<template>
  <div class="number-control">
    <input
      type="range"
      :aria-label="control.label"
      :aria-valuetext="control.unit ? `${value} ${control.unit}` : undefined"
      :min="control.min"
      :max="control.max"
      :step="control.step"
      :value="value"
      @input="preview"
      @change="commit"
      @pointerup="commit"
      @lostpointercapture="commit"
      @pointercancel="commit"
      @blur="commit"
    />
    <span class="readout">{{ control.unit ? `${value} ${control.unit}` : value }}</span>
  </div>
</template>

<style scoped>
.number-control {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
input {
  flex: 1;
  min-width: 0;
  margin-inline: 0;
  accent-color: var(--selected);
}
.readout {
  font: 0.875em var(--mono);
  white-space: nowrap;
}
</style>
