<!-- Displays a slot's parameters. A continuous slider movement carries one undo gesture;
     the parent applies each value or uses it as the level of a new automation line. -->
<script setup lang="ts">
import type { PluginSlot } from '../../core/schema.ts';
import type { ParamInfo } from '../../engine/protocol.ts';

const props = defineProps<{ slot: PluginSlot; params: readonly ParamInfo[]; loading?: boolean }>();
const emit = defineEmits<{
  change: [param: string, value: number, gesture: string];
  line: [param: string, value: number];
}>();

let gesture: string | undefined;
function begin() {
  gesture ??= crypto.randomUUID();
}
function end() {
  gesture = undefined;
}
function change(param: string, event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  emit('change', param, input.valueAsNumber, gesture ?? crypto.randomUUID());
}
function valueFor(param: ParamInfo) {
  return props.slot.params[param.id] ?? param.value;
}
function displayValue(param: ParamInfo) {
  const value = valueFor(param);
  return value === param.value && param.text ? param.text : `${Number((value * 100).toFixed(1))}%`;
}
</script>

<template>
  <section class="plugin-params" :aria-label="`${slot.plugin.name} parameters`">
    <h3>{{ slot.plugin.name }} parameters</h3>
    <p v-if="loading" role="status">Loading parameters…</p>
    <p v-else-if="!params.length">No parameters available.</p>
    <ul v-else>
      <li v-for="param in params" :key="param.id">
        <label>
          <span>{{ param.name }}</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.001"
            :value="valueFor(param)"
            :aria-valuetext="displayValue(param)"
            @pointerdown="begin"
            @pointerup="end"
            @pointercancel="end"
            @keydown="begin"
            @keyup="end"
            @blur="end"
            @input="change(param.id, $event)"
          />
        </label>
        <span class="value">{{ displayValue(param) }}</span>
        <button
          type="button"
          :aria-label="`Make automation line for ${param.name}`"
          @click="emit('line', param.id, valueFor(param))"
        >
          Make line
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.plugin-params {
  padding: 12px 16px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
h3,
p,
ul {
  margin: 0;
}
h3 {
  font-size: 14px;
}
p {
  margin-top: 8px;
  color: var(--muted);
}
ul {
  list-style: none;
  padding: 0;
  max-height: 18rem;
  overflow: auto;
  margin-top: 6px;
}
li,
label {
  display: flex;
  align-items: center;
  gap: 8px;
}
li {
  border-top: 1px solid var(--line);
  padding-block: 6px;
}
label {
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
}
label span {
  flex: 1 1 12ch;
  overflow-wrap: anywhere;
}
input {
  flex: 2 1 10ch;
  min-width: 0;
  accent-color: var(--fg);
}
.value {
  font: 11px var(--mono);
  width: 8ch;
  overflow-wrap: anywhere;
  text-align: right;
}
</style>
