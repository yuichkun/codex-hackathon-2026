<!-- Hosts the arrangement, transport, skill controls and note editor for the current project. -->
<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import {
  createVoiceDeliveryQueue,
  createVoiceFeedback,
  createVoiceInput,
  type VoiceState,
} from '../ai/voice.ts';
import type { HostVoice } from '../host/api.ts';
import { PPQ } from '../core/schema.ts';
import type { PluginInfo } from '../engine/protocol.ts';
import { getHost } from '../host/index.ts';
import { createAppState } from './app-state.ts';
import { generatedAudioTransaction, generationRange } from './generate.ts';
import AiPanel from './views/AiPanel.vue';
import GeneratePanel from './views/GeneratePanel.vue';
import PianoRollView from './views/PianoRollView.vue';
import PluginParams from './views/PluginParams.vue';
import PluginPicker from './views/PluginPicker.vue';
import SampleBrowser from './views/SampleBrowser.vue';
import { useSampleBrowser } from './views/samples/browser.ts';
import SkillBrowser from './views/SkillBrowser.vue';
import SkillPanel from './views/SkillPanel.vue';
import TimelineView from './views/TimelineView.vue';
import TransportBar from './views/TransportBar.vue';
import VoiceButton from './views/VoiceButton.vue';

const host = getHost();
const state = createAppState(host);
const { project, session, focusedRegion, history, canUndo, canRedo, engineKind, error } = state;
const sampleBrowser = useSampleBrowser(host.samples, state.sampleActions, () => session.value);
const { samples, previewing, error: sampleError } = sampleBrowser;
const { status, items, busy } = state.ai;
const editor = ref<HTMLElement>();
const range = computed(() => generationRange(project.value));
const generating = ref(false);
const generationError = ref('');
let editorClosed = false;

async function generateAudio(prompt: string) {
  if (!host.generate || generating.value || !prompt.trim()) return;
  generating.value = true;
  generationError.value = '';
  const requestedProject = project.value;
  const folder = state.projectFolder;
  const target = session.value.selection.tracks[0];
  const requestedRange = range.value;
  try {
    await state.loaded;
    if (editorClosed) return;
    if (project.value !== requestedProject || folder !== state.projectFolder)
      throw new Error('The project changed. Try again.');
    const result = await host.generate.generate({
      project: folder,
      prompt,
      durationSec: requestedRange.durationSec,
    });
    if (editorClosed) return;
    if (folder !== state.projectFolder) throw new Error('The project changed. Try again.');
    const placed = state.commit(
      generatedAudioTransaction(project.value, requestedRange, target, prompt, result.audio),
    );
    if (!placed.ok) generationError.value = placed.error.message;
  } catch (reason) {
    generationError.value = reason instanceof Error ? reason.message : String(reason);
  } finally {
    generating.value = false;
  }
}

const voiceHost = getHost().voice;
const voiceStatus = ref<Awaited<ReturnType<HostVoice['status']>>>({ state: 'off' });
const voiceState = ref<VoiceState>('idle');
const voicePartial = ref('');
const voiceLevel = ref(0);
const voiceError = ref('');
const voiceNotice = ref('');
const undelivered = ref<{ text: string; uncertain: boolean }>();
const feedback = createVoiceFeedback((message) => {
  voiceNotice.value = message;
});
const voiceAvailable = computed(
  () => voiceStatus.value.state === 'ready' && status.value?.state === 'ready',
);
const voiceDetail = computed(
  () =>
    voiceError.value ||
    voiceStatus.value.detail ||
    (status.value?.state !== 'ready' ? 'Voice commands need a ready studio assistant.' : ''),
);
const voiceCommands = createVoiceDeliveryQueue({
  deliver: (text) => state.ai.sendVoice(text),
  pending() {
    undelivered.value = undefined;
    feedback.pending();
  },
  accepted(id, text) {
    feedback.heard(id, text);
    // The terminal event can reach the page before the IPC acknowledgment.
    const done = items.value.findLast((item) => item.id === id && item.kind === 'done');
    if (done?.kind === 'done') feedback.receive(done);
  },
  failed(text, uncertain) {
    undelivered.value = { text, uncertain };
    feedback.failed(uncertain);
  },
});
const voice =
  voiceHost &&
  createVoiceInput(voiceHost, {
    onState: (next) => {
      voiceState.value = next;
    },
    onPartial: (text) => {
      voicePartial.value = text;
    },
    onLevel: (level) => {
      voiceLevel.value = level;
    },
    onError: (message) => {
      voiceError.value = message;
    },
    onFinal: voiceCommands.enqueue,
  });

function toggleVoice() {
  if (voiceState.value !== 'idle') voice?.stop();
  else if (voiceAvailable.value) {
    voiceError.value = '';
    void voice?.start();
  }
}

onMounted(async () => {
  if (!voiceHost) return;
  try {
    voiceStatus.value = await voiceHost.status();
  } catch {
    voiceError.value = 'Voice input is unavailable. You can still type a message.';
  }
});
watch(
  voiceAvailable,
  (ready) => {
    if (!ready) voice?.stop();
  },
  { flush: 'sync' },
);
onBeforeUnmount(() => voice?.stop());
const detachVoiceFeedback = voiceHost && getHost().ai?.onEvent(feedback.receive);
onBeforeUnmount(() => {
  detachVoiceFeedback?.();
  voiceCommands.dispose();
  feedback.dispose();
});

// A tool can create a clip and edit it again before Vue renders either transaction.
watch(
  state.aiChangedRegions,
  async (ids) => {
    await nextTick();
    for (const id of ids) {
      const clip = editor.value?.querySelector(`[data-region-id="${CSS.escape(id)}"]`);
      clip?.animate(
        [
          { boxShadow: 'inset 0 0 0 3px var(--ai)', offset: 0 },
          { boxShadow: 'inset 0 0 0 3px var(--ai)', offset: 0.8 },
          { boxShadow: 'inset 0 0 0 3px transparent' },
        ],
        2800,
      );
    }
  },
  { flush: 'sync' },
);

const { recordGrid } = state;
const { skills, focusedSkill, focusedSkillStatus, skillPanelEvents } = state;
const selectedTrack = computed(() =>
  project.value.tracks.find((track) => track.id === session.value.selection.tracks[0]),
);
const { scoreParts, scoreRegions } = state;
const editorViews = ['Piano roll', 'Notation'] as const;
const editorView = ref<(typeof editorViews)[number]>('Piano roll');
const NotationView = defineAsyncComponent(() => import('./views/NotationView.vue'));

const { plugins } = state;
const { catalog, statuses, params } = plugins;
const rackOpen = ref(false);
const scanning = ref(false);
const selectedSlot = ref<string>();
const pluginTrack = computed(
  () =>
    project.value.tracks.find((track) => track.id === session.value.selection.tracks[0]) ??
    project.value.tracks[0],
);
const pluginSlot = computed(() => {
  const track = pluginTrack.value;
  if (!track) return;
  return (
    [track.instrument, ...track.effects].find((slot) => slot && slot.id === selectedSlot.value) ??
    track.instrument ??
    track.effects[0]
  );
});

async function scanPlugins(rescan = false) {
  if (scanning.value) return;
  scanning.value = true;
  try {
    await plugins.list(rescan);
  } finally {
    scanning.value = false;
  }
}

watch([rackOpen, engineKind], ([open, engine]) => {
  if (open && engine && catalog.value === null) void scanPlugins();
});

function selectPluginTrack(id: string) {
  state.setSession({
    focusedRegion: null,
    selection: { ...session.value.selection, tracks: [id], regions: [], notes: [] },
  });
}

function insertPlugin(info: PluginInfo) {
  if (pluginTrack.value) selectedSlot.value = plugins.insert(pluginTrack.value.id, info);
}

function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.altKey) return;
  const command = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  if (command && key === 's' && !event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) void state.save();
    return;
  }

  const target = event.target;
  const undoOnSkillControl =
    command &&
    key === 'z' &&
    target instanceof HTMLElement &&
    target.matches('.skill-panel :is(input[type="range"], input[type="checkbox"], select)');
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select')) &&
    !undoOnSkillControl
  )
    return;

  if (command && key === 'z') {
    event.preventDefault();
    if (event.shiftKey) state.redo();
    else state.undo();
  } else if (!command && !event.shiftKey && key === ' ') {
    if (target instanceof Element && target.closest('button')) return;
    event.preventDefault();
    if (event.repeat) return;
    if (session.value.playing || session.value.recording) state.stop();
    else state.play();
  }
}

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => {
  editorClosed = true;
  window.removeEventListener('keydown', onKeyDown);
  state.dispose();
});
</script>

<template>
  <div class="studio">
    <header class="project-bar">
      <h1 :title="project.name">{{ project.name }}</h1>
      <TransportBar
        :project="project"
        :session="session"
        :engine="engineKind"
        :history="history"
        :can-undo="canUndo"
        :can-redo="canRedo"
        @play="state.play"
        @stop="state.stop"
        @record="state.record"
        @seek="state.seek"
        @transaction="state.commit"
        @undo="state.undo"
        @redo="state.redo"
        @save="state.save"
      />
    </header>
    <main ref="editor">
      <div class="record-settings" role="group" aria-label="MIDI recording">
        <label>
          MIDI recording track
          <select
            :value="session.armedTrack ?? ''"
            :disabled="session.recording"
            @change="state.selectRecordTrack(($event.target as HTMLSelectElement).value)"
          >
            <option disabled value="">Select track</option>
            <option v-for="track in project.tracks" :key="track.id" :value="track.id">
              {{ track.name }}
            </option>
          </select>
        </label>
        <label>
          Record snap
          <select v-model="recordGrid" :disabled="session.recording">
            <option :value="PPQ">1/4</option>
            <option :value="PPQ / 2">1/8</option>
            <option :value="PPQ / 4">1/16</option>
            <option :value="PPQ / 3">1/8 triplet</option>
          </select>
        </label>
      </div>
      <GeneratePanel
        :range-label="range.label"
        :available="!!host.generate"
        :busy="generating"
        :error="generationError"
        @generate="generateAudio"
      />
      <TimelineView
        :project="project"
        :session="session"
        @transaction="state.commit"
        @session="state.setSession"
        @dragover="sampleBrowser.sampleDrag"
        @drop="sampleBrowser.sampleDrag"
        @seek="state.seek"
      />
      <details
        class="plugins"
        @toggle="!($event.currentTarget as HTMLDetailsElement).open && sampleBrowser.stop()"
      >
        <summary>Samples</summary>
        <SampleBrowser
          :samples="samples"
          :track="selectedTrack?.name"
          :previewing="previewing"
          @preview="sampleBrowser.preview"
          @place="sampleBrowser.place"
        />
        <p v-if="sampleError" role="alert">{{ sampleError }}</p>
      </details>
      <SkillBrowser :skills="skills" :track="selectedTrack?.name" @place="state.placeSkill" />
      <SkillPanel
        v-if="focusedRegion?.source.kind === 'skill'"
        :key="`skill-${focusedRegion.id}`"
        :skill="
          focusedSkill ?? { title: focusedRegion.source.skill, description: '', controls: {} }
        "
        :source="focusedRegion.source"
        :note="focusedSkillStatus?.note"
        :error="focusedSkillStatus?.error"
        v-on="skillPanelEvents"
      />
      <div class="editor-controls" @keydown.space.stop>
        <div role="group" aria-label="Note editor view">
          <button
            v-for="view in editorViews"
            :key="view"
            type="button"
            :aria-pressed="editorView === view"
            @click="editorView = view"
          >
            {{ view }}
          </button>
        </div>
        <details v-if="editorView === 'Notation' && scoreParts.length">
          <summary>Score parts</summary>
          <div class="score-parts">
            <label v-for="{ track, region } in scoreParts" :key="region.id">
              <input
                type="checkbox"
                :checked="scoreRegions.includes(region)"
                @change="state.toggleScorePart(region.id)"
              />
              {{ track.name }} · {{ region.name || region.id }}
            </label>
          </div>
        </details>
      </div>
      <PianoRollView
        v-if="focusedRegion"
        v-show="editorView === 'Piano roll'"
        :key="focusedRegion.id"
        :project="project"
        :session="session"
        :region="focusedRegion"
        @transaction="state.commit"
        @session="state.setSession"
        @audition="state.audition"
      />
      <p v-else-if="editorView === 'Piano roll'" class="empty-editor">
        Select a note region to open the piano roll.
      </p>
      <NotationView
        v-if="editorView === 'Notation'"
        :project="project"
        :session="session"
        :regions="scoreRegions"
      />
      <details
        v-if="pluginTrack"
        class="plugins"
        @toggle="rackOpen = ($event.currentTarget as HTMLDetailsElement).open"
        @keydown.space.stop
      >
        <summary>Track plugins</summary>
        <PluginPicker
          :track="pluginTrack"
          :tracks="project.tracks"
          :plugins="catalog"
          :statuses="statuses"
          :selected-slot="pluginSlot?.id ?? null"
          :engine-kind="engineKind"
          :loading="scanning"
          @track="selectPluginTrack"
          @insert="insertPlugin"
          @select="selectedSlot = $event"
          @open="plugins.open"
          @remove="plugins.remove(pluginTrack.id, $event)"
          @refresh="scanPlugins(true)"
        />
        <PluginParams
          v-if="
            pluginSlot && engineKind === 'native' && statuses[pluginSlot.id]?.status === 'ready'
          "
          :key="pluginSlot.id"
          :slot="pluginSlot"
          :params="params[pluginSlot.id] ?? []"
          :loading="!params[pluginSlot.id]"
          @change="
            (param, value, gesture) =>
              plugins.setParam(pluginTrack!.id, pluginSlot!.id, param, value, gesture)
          "
          @line="(param, value) => plugins.makeLine(pluginTrack!.id, pluginSlot!.id, param, value)"
        />
      </details>
    </main>
    <aside class="assistant">
      <VoiceButton
        v-if="voiceHost"
        :available="voiceAvailable"
        :state="voiceState"
        :detail="voiceDetail"
        :partial="voicePartial"
        :level="voiceLevel"
        :notice="voiceNotice"
        :undelivered="undelivered"
        :retry-enabled="status?.state === 'ready'"
        @retry="voiceCommands.retry"
        @toggle="toggleVoice"
        @keydown.space.stop
      />
      <AiPanel
        :status="status"
        :items="items"
        :busy="busy"
        @send="state.ai.send"
        @steer="state.ai.steer"
        @model="state.ai.setModel"
        @stop="state.ai.stop"
        @keydown.space.stop
      />
    </aside>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
  </div>
</template>

<style scoped>
.studio {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(260px, 24vw, 380px);
  grid-template-rows: auto 1fr;
  align-items: start;
  min-height: 100%;
  background: var(--panel);
}
.project-bar {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: minmax(80px, max-content) minmax(0, 1fr);
  align-items: center;
  position: sticky;
  top: 0;
  z-index: 5;
  background: var(--bg);
  border-bottom: 1px solid var(--line);
}
h1 {
  margin: 0;
  padding-inline: 16px;
  max-width: 15ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 18px;
  letter-spacing: -0.04em;
}
.project-bar :deep(.transport-bar) {
  border: 0;
  border-left: 1px solid var(--line);
}
main {
  display: grid;
  gap: 12px;
  padding: 12px;
}
main > * {
  min-width: 0;
}
.editor-controls,
.editor-controls [role='group'] {
  display: flex;
  align-items: center;
  gap: 4px;
}
.editor-controls button[aria-pressed='true'] {
  color: var(--bg);
  background: var(--selected);
}
.editor-controls details {
  position: relative;
  margin-inline-start: 12px;
}
.editor-controls summary {
  cursor: pointer;
}
.score-parts {
  position: absolute;
  z-index: 3;
  display: grid;
  gap: 6px;
  inset-inline-end: 0;
  width: max-content;
  max-width: min(260px, 75vw);
  max-height: 45vh;
  overflow: auto;
  padding: 10px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.assistant {
  display: flex;
  flex-direction: column;
  height: clamp(320px, 70vh, 740px);
  margin: 12px 12px 12px 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
}
.assistant > :deep(.ai-panel) {
  flex: 1;
}
.plugins summary {
  padding: 10px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
  cursor: pointer;
  font-weight: 600;
}
.record-settings,
.record-settings label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.record-settings {
  gap: 6px 16px;
}
.empty-editor {
  margin: 0;
  padding: 36px 16px;
  text-align: center;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--muted);
}
.error {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 6;
  max-width: min(400px, calc(100vw - 32px));
  margin: 0;
  padding: 10px 14px;
  border: 1px solid var(--warning);
  border-radius: var(--radius);
  color: var(--warning);
  background: var(--bg);
}
@media (max-width: 960px) {
  .studio {
    display: block;
  }
  .assistant {
    margin: 0 12px 12px;
    height: clamp(300px, 50vh, 480px);
  }
}
@media (max-width: 700px) {
  .project-bar {
    position: static;
    grid-template-columns: minmax(0, 1fr);
  }
  h1 {
    padding-block: 8px;
    max-width: 100%;
  }
  .project-bar :deep(.transport-bar) {
    border-left: 0;
    border-top: 1px solid var(--line);
  }
  main {
    gap: 8px;
    padding: 8px;
  }
  .assistant {
    margin: 0 8px 8px;
  }
}
</style>
