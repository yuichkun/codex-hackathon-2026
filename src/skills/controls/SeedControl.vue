<!-- Commit an exact integer that the skill can use to repeat a random sequence. -->
<script setup lang="ts">
import type { SeedControl as Spec } from '../kit.ts';

const props = defineProps<{ control: Spec; value: number }>();
const emit = defineEmits<{ change: [value: number, options: { live: boolean }] }>();

function commit(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  if (Number.isSafeInteger(input.valueAsNumber)) {
    emit('change', input.valueAsNumber, { live: false });
  } else {
    input.value = String(props.value);
  }
}
</script>

<template>
  <input type="number" step="1" :aria-label="control.label" :value="value" @change="commit" />
</template>
