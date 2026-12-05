<!-- Select a MIDI pitch by name within the skill's optional pitch limits. -->
<script setup lang="ts">
import { computed } from 'vue';
import { pitchName } from '../../core/time.ts';
import type { PitchControl as Spec } from '../kit.ts';

const props = defineProps<{ control: Spec; value: number }>();
const emit = defineEmits<{ change: [value: number, options: { live: boolean }] }>();

const pitches = computed(() => {
  const first = Math.max(0, Math.ceil(props.control.min ?? 0));
  const last = Math.min(127, Math.floor(props.control.max ?? 127));
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
});

function choose(event: Event) {
  emit('change', Number((event.currentTarget as HTMLSelectElement).value), { live: false });
}
</script>

<template>
  <select :aria-label="control.label" :value="value" @change="choose">
    <option v-for="pitch in pitches" :key="pitch" :value="pitch">{{ pitchName(pitch) }}</option>
  </select>
</template>
