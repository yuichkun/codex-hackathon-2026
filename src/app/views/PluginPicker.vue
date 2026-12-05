<!-- Browses the engine's catalog and the instrument and effects on one track.
     The caller owns the rack, selection and native editor windows. -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Track } from '../../core/schema.ts';
import type { EngineConnection, PluginInfo } from '../../engine/protocol.ts';
import type { SlotStatus } from '../plugins.ts';

const props = defineProps<{
  track: Track;
  tracks: readonly Track[];
  plugins: readonly PluginInfo[] | null;
  statuses: Readonly<Record<string, SlotStatus>>;
  selectedSlot: string | null;
  engineKind: EngineConnection['kind'] | null;
  loading?: boolean;
}>();
const emit = defineEmits<{
  track: [id: string];
  insert: [plugin: PluginInfo];
  select: [slot: string];
  remove: [slot: string];
  open: [slot: string];
  refresh: [];
}>();

const type = ref<'instrument' | 'effect'>('instrument');
const query = ref('');
const matches = computed(() => {
  const term = query.value.trim().toLowerCase();
  return (props.plugins ?? []).filter(
    (plugin) =>
      plugin.instrument === (type.value === 'instrument') &&
      [plugin.name, plugin.vendor, plugin.format].some((field) =>
        field.toLowerCase().includes(term),
      ),
  );
});
const rack = computed(() =>
  [
    ...(props.track.instrument ? [{ slot: props.track.instrument, role: 'Instrument' }] : []),
    ...props.track.effects.map((slot, index) => ({ slot, role: `Effect ${index + 1}` })),
  ].map(({ slot, role }) => ({ slot, role, status: props.statuses[slot.id] })),
);
</script>

<template>
  <section class="plugin-picker" :aria-label="`Plugins on ${track.name}`">
    <header>
      <label class="track-select">
        Track
        <select
          :value="track.id"
          @change="emit('track', ($event.currentTarget as HTMLSelectElement).value)"
        >
          <option v-for="item in tracks" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
      </label>
      <button
        v-if="engineKind === 'native'"
        type="button"
        :disabled="loading"
        @click="emit('refresh')"
      >
        Rescan
      </button>
    </header>
    <p v-if="!track.instrument" class="builtin">Instrument · Built-in sound</p>
    <ul v-if="rack.length" class="rack" aria-label="Installed on track">
      <li v-for="{ slot, role, status } in rack" :key="slot.id">
        <span class="role">{{ role }}</span>
        <button
          type="button"
          :aria-pressed="selectedSlot === slot.id"
          :title="`Show parameters for ${slot.plugin.name}`"
          @click="emit('select', slot.id)"
        >
          {{ slot.plugin.name }}
        </button>
        <span v-if="status && engineKind === 'native'" class="status" role="status">
          {{ { loading: 'Loading…', failed: 'Failed', ready: 'Ready' }[status.status] }}
          {{ status.message }}
        </span>
        <button
          type="button"
          :aria-label="`Open ${slot.plugin.name} editor`"
          :disabled="engineKind !== 'native' || status?.status !== 'ready'"
          @click="emit('open', slot.id)"
        >
          Open
        </button>
        <button
          type="button"
          :aria-label="`Remove ${slot.plugin.name}`"
          @click="emit('remove', slot.id)"
        >
          Remove
        </button>
      </li>
    </ul>

    <p v-if="engineKind === 'fake'" class="notice">
      The stand-in engine uses built-in sound. Open the Mac app to use installed plugins.
    </p>
    <p v-else-if="!engineKind || loading" class="notice" role="status">
      Loading plugins…
    </p>
    <p v-else-if="plugins === null" class="notice">Select Rescan to load the plugin list.</p>
    <p v-else-if="!plugins.length" class="notice">No installed plugins found.</p>
    <div v-else class="browser">
      <div class="tools">
        <button type="button" :aria-pressed="type === 'instrument'" @click="type = 'instrument'">
          Instruments
        </button>
        <button type="button" :aria-pressed="type === 'effect'" @click="type = 'effect'">
          Effects
        </button>
        <input
          v-model="query"
          type="search"
          aria-label="Search plugins"
          placeholder="Search plugins"
        />
      </div>
      <ul v-if="matches.length" class="catalog" aria-label="Matching plugins">
        <li v-for="plugin in matches" :key="`${plugin.format}:${plugin.uid}`">
          <strong>{{ plugin.name }}</strong>
          <span class="meta">{{ [plugin.vendor, plugin.format].filter(Boolean).join(' · ') }}</span>
          <button
            type="button"
            :aria-label="`${type === 'instrument' && track.instrument ? 'Replace instrument with' : 'Insert'} ${plugin.name}`"
            @click="emit('insert', plugin)"
          >
            {{ type === 'instrument' && track.instrument ? 'Replace' : 'Insert' }}
          </button>
        </li>
      </ul>
      <p v-else class="notice">
        No matching {{ type === 'instrument' ? 'instruments' : 'effects' }}.
      </p>
    </div>
  </section>
</template>

<style scoped>
.plugin-picker {
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
}
header,
.tools,
li {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
header {
  justify-content: space-between;
}
p,
ul {
  margin: 0;
}
.track-select {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  min-width: 0;
}
select {
  font: inherit;
  color: var(--fg);
  background: var(--bg);
  border: 1px solid var(--line);
  padding: 4px;
  border-radius: var(--radius);
  max-width: 100%;
}
ul {
  padding: 0;
  list-style: none;
}
li {
  padding-block: 6px;
  border-bottom: 1px solid var(--line);
}
.role,
.meta,
.status,
.builtin,
.notice {
  color: var(--muted);
}
.role {
  min-width: 8ch;
}
.status {
  font-size: 12px;
}
.builtin,
.notice,
.browser {
  margin-top: 10px;
}
.catalog {
  max-height: 12rem;
  overflow: auto;
  margin-top: 4px;
}
.catalog button {
  margin-left: auto;
}
button[aria-pressed='true'] {
  background: var(--selected);
  color: var(--bg);
  border-color: var(--selected);
}
input {
  flex: 1 1 14ch;
  min-width: 0;
  color: var(--fg);
  background: var(--bg);
  font: inherit;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 5px 8px;
}
</style>
