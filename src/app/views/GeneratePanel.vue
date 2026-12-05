<!-- Compose an instrumental prompt for the loop. The parent owns generation and edits. -->
<script setup lang="ts">
import { ref, watch } from 'vue';

const props = defineProps<{
  rangeLabel: string;
  available: boolean;
  busy: boolean;
  error?: string;
}>();
const emit = defineEmits<{ generate: [prompt: string] }>();
const prompt = ref('');
const elapsed = ref(0);

watch(
  () => props.busy,
  (busy, _, onCleanup) => {
    elapsed.value = 0;
    if (!busy) return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      elapsed.value = Math.floor((performance.now() - start) / 1000);
    }, 1000);
    onCleanup(() => window.clearInterval(timer));
  },
  { immediate: true },
);

function submit() {
  const text = prompt.value.trim();
  if (props.available && !props.busy && text) emit('generate', text);
}
</script>

<template>
  <form
    class="generate-panel"
    aria-label="Generate loop audio"
    @submit.prevent="submit"
    @keydown.space.stop
  >
    <div class="heading">
      <label for="loop-prompt">Generate loop audio</label>
      <span class="range">{{ rangeLabel }}</span>
    </div>
    <div class="controls">
      <input
        id="loop-prompt"
        v-model="prompt"
        :disabled="busy || !available"
        placeholder="Describe the sound… e.g. warm analog pad, D minor"
        aria-label="Sound description"
      />
      <button type="submit" :disabled="!available || busy || !prompt.trim()">Generate</button>
    </div>
    <p v-if="!available" role="status">Generation needs the Mac app</p>
    <p v-else-if="busy" role="status">
      Generating… <span class="elapsed">{{ elapsed }} s</span>
    </p>
    <p v-else-if="error" class="error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.generate-panel {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 10px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
}
.heading,
.controls {
  display: flex;
  align-items: center;
  gap: 8px 14px;
}
.heading {
  flex-wrap: wrap;
  justify-content: space-between;
}
label {
  font-weight: 600;
}
.range,
.elapsed {
  color: var(--muted);
  font: 12px var(--mono);
}
input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 7px 9px;
  background: var(--bg);
  color: var(--fg);
  font: inherit;
}
input:focus-visible,
button:focus-visible {
  outline: 2px solid var(--human);
  outline-offset: 2px;
}
button {
  align-self: stretch;
  color: var(--bg);
  border-color: var(--human);
  background: var(--human);
  font-weight: 600;
}
button:disabled {
  border-color: var(--line);
  background: var(--panel);
  color: var(--muted);
  cursor: default;
}
p {
  margin: 0;
  color: var(--muted);
}
.error {
  color: var(--warning);
  overflow-wrap: anywhere;
}
</style>
