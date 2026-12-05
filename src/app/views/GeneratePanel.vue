<!-- Restyle the selected region. The host parent renders audio and commits the take. -->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { RestyleIntent, RestylePhase, RestyleTarget } from '../generate.ts';

const props = defineProps<{
  target?: RestyleTarget;
  available: boolean;
  phase: RestylePhase;
  error?: string;
}>();
const emit = defineEmits<{ restyle: [intent: RestyleIntent] }>();
const prompt = ref('');
const kind = ref<RestyleIntent['kind']>('cover');
const strength = ref(1);
const elapsed = ref(0);
const busy = computed(() => props.phase === 'rendering' || props.phase === 'generating');
const canRestyle = computed(() =>
  Boolean(
    props.available &&
    props.target &&
    !props.target.tooLong &&
    !busy.value &&
    prompt.value.trim() &&
    (kind.value === 'cover' || props.target.repaint),
  ),
);

watch(
  () => props.phase,
  (phase, _, onCleanup) => {
    elapsed.value = 0;
    if (phase !== 'generating') return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      elapsed.value = Math.floor((performance.now() - start) / 1000);
    }, 1000);
    onCleanup(() => window.clearInterval(timer));
  },
  { immediate: true },
);

function submit() {
  if (!canRestyle.value) return;
  const text = prompt.value.trim();
  emit(
    'restyle',
    kind.value === 'cover'
      ? { kind: 'cover', prompt: text, strength: strength.value }
      : { kind: 'repaint', prompt: text },
  );
}
</script>

<template>
  <form
    class="generate-panel"
    aria-label="Restyle with AI"
    @submit.prevent="submit"
    @keydown.space.stop
  >
    <header>
      <h2>Restyle with AI</h2>
      <p class="target">{{ target?.label ?? 'Select a region to restyle' }}</p>
      <p v-if="target?.tooLong" class="error" role="status">Too long to restyle (max 60 s)</p>
    </header>
    <label class="mode">
      Mode
      <select v-model="kind" aria-label="Mode" :disabled="busy">
        <option value="cover">Cover</option>
        <option value="repaint">Repaint loop range</option>
      </select>
    </label>
    <label class="prompt">
      Sound description
      <textarea
        v-model="prompt"
        rows="2"
        :disabled="busy || !available"
        placeholder="Describe the sound… e.g. real string quartet, warm"
      ></textarea>
    </label>
    <label v-if="kind === 'cover'" class="strength">
      <span class="strength-value"
        >Strength <output>{{ strength.toFixed(1) }}</output></span
      >
      <input
        v-model.number="strength"
        aria-label="Strength"
        dir="rtl"
        type="range"
        min="0.2"
        max="1"
        step="0.1"
        :disabled="busy"
      />
      <span class="scale" aria-hidden="true"><span>Faithful</span> ↔ <span>Free</span></span>
    </label>
    <p v-else-if="target" class="window">
      {{
        target.repaint
          ? `Repaint ${target.repaint.startSec.toFixed(1)}–${target.repaint.endSec.toFixed(1)} s of the region`
          : 'Move the loop to overlap this region.'
      }}
    </p>
    <p class="disclosure" id="restyle-disclosure">
      Restyle sends the selected region’s audio and your prompt to fal.ai.
    </p>
    <button type="submit" aria-describedby="restyle-disclosure" :disabled="!canRestyle">
      Restyle
    </button>
    <p v-if="!available" role="status">Needs the Mac app</p>
    <p v-else-if="phase === 'rendering'" role="status">Rendering source…</p>
    <p v-else-if="phase === 'generating'" role="status">Generating… {{ elapsed }} s</p>
    <p v-else-if="error" class="error" role="alert">{{ error }}</p>
    <p v-else-if="phase === 'done'" role="status">Take added.</p>
  </form>
</template>

<style scoped>
.generate-panel {
  display: grid;
  align-content: start;
  gap: 12px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
}
header,
label {
  display: grid;
  gap: 5px;
  min-width: 0;
}
h2,
p {
  margin: 0;
}
h2 {
  font-size: 14px;
}
.target,
.disclosure,
.window {
  color: var(--muted);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.target,
.scale,
.disclosure {
  font-size: 12px;
}
.mode,
.strength-value,
.scale {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
label {
  font-weight: 600;
}
output,
.scale {
  font-weight: 400;
  color: var(--muted);
}
output {
  font: 12px var(--mono);
}
select,
textarea {
  min-width: 0;
  padding: 5px 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-weight: 400;
}
textarea {
  width: 100%;
  min-height: 4em;
  resize: vertical;
}
input[type='range'] {
  width: 100%;
  margin: 0;
  accent-color: var(--human);
}
:is(select, textarea, input, button):focus-visible {
  outline: 2px solid var(--human);
  outline-offset: 2px;
}
button {
  padding-block: 6px;
  border-color: var(--human);
  background: var(--human);
  color: var(--bg);
  font-weight: 600;
}
button:disabled {
  border-color: var(--line);
  background: var(--panel);
  color: var(--muted);
  cursor: default;
}
.error {
  color: var(--warning);
  overflow-wrap: anywhere;
}
</style>
