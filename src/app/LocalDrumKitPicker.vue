<!-- Select a local one-shot kit for the current track in the native engine. -->
<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import type { LocalDrumKit } from './local-drum-kit.ts';
import { parseLocalDrumKitManifest } from './local-drum-kit-settings.ts';

const props = defineProps<{ trackName: string; enabled: boolean; active: boolean }>();
const emit = defineEmits<{ change: [kit: LocalDrumKit | null] }>();
const summary = ref('');
const error = ref('');
let selection = 0;

function reset() {
  selection++;
  summary.value = '';
  error.value = '';
}

watch(() => [props.trackName, props.enabled], reset);
onBeforeUnmount(reset);

async function load(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !props.enabled) return;
  const current = ++selection;
  error.value = '';
  try {
    if (file.size > 64 * 1024) throw new Error('Choose a kit manifest of 64 KiB or less.');
    const kit = parseLocalDrumKitManifest(await file.text());
    if (current !== selection) return;
    emit('change', kit);
    const count = Object.keys(kit).length;
    summary.value = `${file.name} · ${count} mapped ${count === 1 ? 'note' : 'notes'}`;
  } catch (cause) {
    if (current === selection)
      error.value = cause instanceof Error ? cause.message : 'Could not read the kit manifest.';
  } finally {
    if (input.files?.[0] === file) input.value = '';
  }
}

function clear() {
  reset();
  emit('change', null);
}
</script>

<template>
  <section class="kit" :aria-label="`Local drum kit for ${trackName}`">
    <strong>Local drum kit · {{ trackName }}</strong>
    <template v-if="enabled">
      <label>
        Kit manifest (.json)
        <input type="file" accept=".json,application/json" @change="load" />
      </label>
      <span v-if="active" role="status">{{ summary || 'Local kit active' }}</span>
      <button v-if="active" type="button" @click="clear">Clear kit</button>
      <span v-if="error" role="alert">{{ error }}</span>
    </template>
    <span v-else>Open the Mac app with the native audio engine to use a local kit.</span>
  </section>
</template>

<style scoped>
.kit,
label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.kit {
  padding: 8px 16px;
}
input {
  max-width: 100%;
  font: inherit;
}
span {
  overflow-wrap: anywhere;
}
</style>
