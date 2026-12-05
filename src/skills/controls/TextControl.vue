<!-- Pass free text through to the skill as the musician types. -->
<script setup lang="ts">
import type { TextControl as Spec } from '../kit.ts';

defineProps<{ control: Spec; value: string }>();
const emit = defineEmits<{ change: [value: string, options: { live: boolean }] }>();

function edit(event: Event) {
  emit('change', (event.currentTarget as HTMLInputElement).value, { live: false });
}
</script>

<template>
  <input type="text" :aria-label="control.label" :value="value" @input="edit" />
</template>
