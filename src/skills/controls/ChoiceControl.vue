<!-- Select one of the options in the order declared by the skill. -->
<script setup lang="ts">
import type { ChoiceControl as Spec } from '../kit.ts';

defineProps<{ control: Spec; value: string }>();
const emit = defineEmits<{ change: [value: string, options: { live: boolean }] }>();

function choose(event: Event) {
  emit('change', (event.currentTarget as HTMLSelectElement).value, { live: false });
}
</script>

<template>
  <select :aria-label="control.label" :value="value" @change="choose">
    <option v-for="option in control.options" :key="option" :value="option">{{ option }}</option>
  </select>
</template>
