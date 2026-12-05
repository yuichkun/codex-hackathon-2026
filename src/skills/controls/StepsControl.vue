<!-- Toggles individual steps in a labeled rhythm grid without mutating the skill source. -->
<script setup lang="ts">
import type { StepsControl } from '../kit.ts';

const props = defineProps<{ control: StepsControl; value: boolean[][] }>();
const emit = defineEmits<{ change: [value: boolean[][], options: { live: boolean }] }>();

function toggle(row: number, step: number) {
  const next = props.control.rows.map((_, r) =>
    Array.from({ length: props.control.steps }, (_, s) => {
      const active = props.value[r]?.[s] ?? false;
      return r === row && s === step ? !active : active;
    }),
  );
  emit('change', next, { live: false });
}
</script>

<template>
  <div class="steps" role="group" :aria-label="control.label">
    <div class="grid" :style="{ '--count': control.steps }">
      <template v-for="(name, row) in control.rows" :key="row">
        <span class="row-label">{{ name }}</span>
        <button
          v-for="step in control.steps"
          :key="step"
          type="button"
          :aria-label="name + ', step ' + step"
          :aria-pressed="value[row]?.[step - 1] ?? false"
          :class="{ downbeat: (step - 1) % 4 === 0 }"
          @click="toggle(row, step - 1)"
        ></button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.steps {
  overflow-x: auto;
  padding: 2px;
}
.grid {
  display: grid;
  gap: 4px;
  grid-template-columns: max-content repeat(var(--count), minmax(18px, 1fr));
  align-items: center;
}
.row-label {
  font-size: 11px;
  color: var(--fg);
  padding-right: 4px;
}
.grid button {
  height: 24px;
  min-width: 0;
  padding: 0;
  border: 1px solid var(--line);
  background: var(--panel);
  border-radius: 3px;
}
.grid button.downbeat {
  border-left: 2px solid var(--muted);
}
.grid button[aria-pressed='true'] {
  border-color: var(--selected);
  background: var(--selected);
}
.grid button:hover {
  border-color: var(--fg);
}
.grid button:focus-visible {
  outline: 2px solid var(--human);
  outline-offset: 1px;
}
</style>
