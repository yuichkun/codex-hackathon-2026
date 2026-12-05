<!-- The studio's frame. The arrangement and the assistant stay in place. The library on the
     left holds what can be brought into the song, and one detail area follows the selection. -->
<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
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
import { releaseRestyleSource } from './render-restyle.ts';
import {
  restyleTarget,
  restyleTransaction,
  type RestyleIntent,
  type RestylePhase,
  type RestyleTarget,
} from './generate.ts';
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
const target = computed(() => restyleTarget(project.value, session.value.selection.regions[0]));
const activeTarget = ref<RestyleTarget>();
const restylePhase = ref<RestylePhase>('idle');
const restyleError = ref('');
let editorClosed = false;

async function restyleAudio(intent: RestyleIntent) {
  const generator = host.generate;
  const selected = target.value;
  if (!generator || !selected || selected.tooLong || !intent.prompt.trim()) return;
  if (restylePhase.value === 'rendering' || restylePhase.value === 'generating') return;
  if (intent.kind === 'repaint' && !selected.repaint) return;

  // The click authorizes this region and project, even if selection changes during inference.
  const snapshot = project.value;
  const folder = state.projectFolder;
  activeTarget.value = selected;
  restylePhase.value = 'rendering';
  restyleError.value = '';
  let source: string | undefined;
  let failure: unknown;
  try {
    await state.loaded;
    if (editorClosed) return;
    if (snapshot !== project.value || folder !== state.projectFolder)
      throw new Error('The project changed. Select the region and try again.');
    const reservation = await generator.prepareSource(folder, selected.durationSec);
    source = reservation.source;
    if (editorClosed) return;
    await state.renderRestyleSource(snapshot, selected.regionId, reservation.file);
    if (editorClosed) return;
    if (snapshot !== project.value || folder !== state.projectFolder)
      throw new Error('The project changed before sending. Try again.');
    restylePhase.value = 'generating';
    const common = { project: folder, source, prompt: intent.prompt };
    const result = await generator.generate(
      intent.kind === 'cover'
        ? { ...common, kind: 'cover', strength: intent.strength, bpm: selected.bpm }
        : { ...common, kind: 'repaint', ...selected.repaint! },
    );
    if (editorClosed) return;
    if (folder !== state.projectFolder) throw new Error('The project changed during generation.');
    const placed = state.commit(
      restyleTransaction(project.value, selected, intent.prompt, result.audio),
    );
    if (!placed.ok) throw new Error(placed.error.message);
    restylePhase.value = 'done';
  } catch (reason) {
    failure = reason;
    restyleError.value = reason instanceof Error ? reason.message : String(reason);
    restylePhase.value = 'idle';
  } finally {
    activeTarget.value = undefined;
    // The host also retires a source on consumption or expiry.
    if (source) await releaseRestyleSource(generator, folder, source, failure).catch(() => {});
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
let aiChangedAt = 0;
watch(
  state.aiChangedRegions,
  async (ids) => {
    aiChangedAt = performance.now();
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
// Selecting a track arms it, so the selected track is where a take lands.
const recordTrack = computed(() => {
  const id = session.value.armedTrack ?? session.value.selection.tracks[0];
  return project.value.tracks.find((track) => track.id === id);
});
const { scoreParts, scoreRegions } = state;
const NotationView = defineAsyncComponent(() => import('./views/NotationView.vue'));

// The library holds what can be brought into the song.
const libraries = ['Skills', 'Samples', 'Generate'] as const;
const library = ref<(typeof libraries)[number]>('Skills');
const libraryOpen = ref(true);
watch([library, libraryOpen], ([shown, open]) => {
  if (!open || shown !== 'Samples') sampleBrowser.stop();
});

// One detail area shows the focused region, or else the selected track. Selecting never
// opens it: a double-click, its own Open button, or a newly placed skill does.
const detailViews = {
  skill: ['Controls', 'Piano roll', 'Score'],
  notes: ['Piano roll', 'Score'],
  track: ['Instrument and effects'],
} as const;
const detailOpen = ref(false);
const detailHeight = ref<number>();
const chosenView = reactive<Record<keyof typeof detailViews, string>>({
  skill: 'Controls',
  notes: 'Piano roll',
  track: 'Instrument and effects',
});
const subject = computed(() => {
  const region = focusedRegion.value;
  if (region) {
    const track = project.value.tracks.find((item) =>
      item.regions.some((other) => other.id === region.id),
    )?.name;
    return region.source.kind === 'skill'
      ? {
          kind: 'skill' as const,
          label: 'Skill',
          title: focusedSkill.value?.title ?? region.source.skill,
          track,
        }
      : { kind: 'notes' as const, label: 'Notes', title: region.name || region.id, track };
  }
  const track = selectedTrack.value;
  return track && { kind: 'track' as const, label: 'Track', title: track.name, track: undefined };
});
const detailView = computed(() => subject.value && chosenView[subject.value.kind]);

function chooseView(name: string) {
  if (subject.value) chosenView[subject.value.kind] = name;
}

// The first click of a double-click has already selected what is under the pointer.
// The timeline captures the pointer while it drags, so find the element by position.
function openFromTimeline(event: MouseEvent) {
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  if (hit?.closest('[data-region-id], .track-name')) detailOpen.value = true;
}

function placeSkill(name: string) {
  state.placeSkill(name);
  if (focusedRegion.value?.source.kind === 'skill') detailOpen.value = true;
}

// When the assistant has just made or changed the skill region in focus, show its controls.
watch([() => session.value.focusedRegion, state.aiChangedRegions], ([focus, changed]) => {
  if (
    focus &&
    changed.includes(focus) &&
    performance.now() - aiChangedAt < 3000 &&
    focusedRegion.value?.source.kind === 'skill'
  )
    detailOpen.value = true;
});

function resizeDetail(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement;
  const detail = handle.parentElement;
  if (!detail || event.button !== 0) return;
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);
  const bottom = detail.getBoundingClientRect().bottom;
  const move = (moved: PointerEvent) => {
    detailHeight.value = Math.max(200, Math.min(window.innerHeight - 220, bottom - moved.clientY));
  };
  const finish = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', finish);
    handle.removeEventListener('pointercancel', finish);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', finish);
  handle.addEventListener('pointercancel', finish);
}

const { plugins } = state;
const { catalog, statuses, params } = plugins;
const rackOpen = computed(() => detailOpen.value && subject.value?.kind === 'track');
const scanning = ref(false);
const selectedSlot = ref<string>();
const pluginSlot = computed(() => {
  const track = selectedTrack.value;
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
  if (selectedTrack.value) selectedSlot.value = plugins.insert(selectedTrack.value.id, info);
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
  <div class="studio" :class="{ 'library-closed': !libraryOpen }">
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
      >
        <template #record>
          <div class="record-settings" role="group" aria-label="MIDI recording">
            <div class="record-field">
              <span>Records to</span>
              <strong>{{ recordTrack?.name ?? 'No track' }}</strong>
            </div>
            <label class="record-field">
              <span>Record snap</span>
              <select v-model="recordGrid" :disabled="session.recording">
                <option :value="PPQ">1/4</option>
                <option :value="PPQ / 2">1/8</option>
                <option :value="PPQ / 4">1/16</option>
                <option :value="PPQ / 3">1/8 triplet</option>
              </select>
            </label>
          </div>
        </template>
      </TransportBar>
    </header>

    <aside class="library" aria-label="Library">
      <div class="library-bar">
        <div v-if="libraryOpen" class="tabs" role="group" aria-label="Library section">
          <button
            v-for="name in libraries"
            :key="name"
            type="button"
            :aria-pressed="library === name"
            @click="library = name"
          >
            {{ name }}
          </button>
        </div>
        <button
          type="button"
          class="library-toggle"
          :aria-expanded="libraryOpen"
          :aria-label="libraryOpen ? 'Hide library' : 'Show library'"
          :title="libraryOpen ? 'Hide library' : 'Show library'"
          @click="libraryOpen = !libraryOpen"
        >
          {{ libraryOpen ? '‹' : '›' }}
        </button>
      </div>
      <div v-show="libraryOpen" class="library-body">
        <GeneratePanel
          v-show="library === 'Generate'"
          :target="activeTarget ?? target"
          :available="!!host.generate"
          :phase="restylePhase"
          :error="restyleError"
          @restyle="restyleAudio"
        />
        <SkillBrowser
          v-show="library === 'Skills'"
          :skills="skills"
          :track="selectedTrack?.name"
          @place="placeSkill"
        />
        <div v-show="library === 'Samples'">
          <SampleBrowser
            :samples="samples"
            :track="selectedTrack?.name"
            :previewing="previewing"
            @preview="sampleBrowser.preview"
            @place="sampleBrowser.place"
          />
          <p v-if="sampleError" role="alert" class="library-error">{{ sampleError }}</p>
        </div>
      </div>
    </aside>

    <main ref="editor" class="workspace">
      <div class="arrangement" @dblclick.capture="openFromTimeline">
        <TimelineView
          :project="project"
          :session="session"
          @transaction="state.commit"
          @session="state.setSession"
          @dragover="sampleBrowser.sampleDrag"
          @drop="sampleBrowser.sampleDrag"
          @seek="state.seek"
        />
      </div>
      <section
        v-if="subject"
        class="detail"
        :class="{ open: detailOpen }"
        :data-kind="subject.kind"
        :style="detailOpen && detailHeight ? { '--detail-height': detailHeight + 'px' } : undefined"
        aria-label="Detail"
      >
        <div
          v-if="detailOpen"
          class="detail-resize"
          title="Drag to resize"
          @pointerdown="resizeDetail"
        ></div>
        <header class="detail-bar" @keydown.space.stop>
          <button
            type="button"
            class="detail-heading as-written"
            :aria-expanded="detailOpen"
            @click="detailOpen = !detailOpen"
          >
            <span class="detail-kind">{{ subject.label }}</span>
            <strong>{{ subject.title }}</strong>
            <span v-if="subject.track" class="detail-track">on {{ subject.track }}</span>
          </button>
          <template v-if="detailOpen">
            <div
              v-if="detailViews[subject.kind].length > 1"
              class="tabs"
              role="group"
              aria-label="Detail view"
            >
              <button
                v-for="name in detailViews[subject.kind]"
                :key="name"
                type="button"
                :aria-pressed="detailView === name"
                @click="chooseView(name)"
              >
                {{ name }}
              </button>
            </div>
            <details v-if="detailView === 'Score' && scoreParts.length" class="score-menu">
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
          </template>
          <span v-else class="detail-hint">Double-click a clip or a track name to open it.</span>
          <button type="button" class="detail-toggle" @click="detailOpen = !detailOpen">
            {{ detailOpen ? 'Close' : 'Open' }}
          </button>
        </header>
        <div v-if="detailOpen" class="detail-body">
          <template v-if="focusedRegion">
            <SkillPanel
              v-if="focusedRegion.source.kind === 'skill'"
              v-show="detailView === 'Controls'"
              :key="`skill-${focusedRegion.id}`"
              :skill="
                focusedSkill ?? { title: focusedRegion.source.skill, description: '', controls: {} }
              "
              :source="focusedRegion.source"
              :note="focusedSkillStatus?.note"
              :error="focusedSkillStatus?.error"
              v-on="skillPanelEvents"
            />
            <PianoRollView
              v-show="detailView === 'Piano roll'"
              :key="focusedRegion.id"
              :project="project"
              :session="session"
              :region="focusedRegion"
              @transaction="state.commit"
              @session="state.setSession"
              @audition="state.audition"
            />
            <NotationView
              v-if="detailView === 'Score'"
              :project="project"
              :session="session"
              :regions="scoreRegions"
            />
          </template>
          <div v-else-if="selectedTrack" class="track-detail" @keydown.space.stop>
            <PluginPicker
              :track="selectedTrack"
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
              @remove="plugins.remove(selectedTrack.id, $event)"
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
                  plugins.setParam(selectedTrack!.id, pluginSlot!.id, param, value, gesture)
              "
              @line="
                (param, value) => plugins.makeLine(selectedTrack!.id, pluginSlot!.id, param, value)
              "
            />
          </div>
        </div>
      </section>
    </main>

    <aside class="assistant">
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
    </aside>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
  </div>
</template>

<style scoped>
.studio {
  --library-width: clamp(232px, 19vw, 300px);
  --assistant-width: clamp(280px, 25vw, 400px);
  display: grid;
  grid-template-columns: var(--library-width) minmax(0, 1fr) var(--assistant-width);
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  overflow: hidden;
  background: var(--canvas);
}
.studio.library-closed {
  --library-width: 36px;
}
.project-bar {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: minmax(80px, max-content) minmax(0, 1fr);
  align-items: center;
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
.record-settings {
  display: flex;
  align-items: center;
}
.record-field {
  display: grid;
  align-content: center;
  gap: 1px;
  padding: 2px 10px;
  white-space: nowrap;
}
.record-field + .record-field {
  border-left: 1px solid var(--line);
}
.record-field > span {
  color: var(--muted);
  font: 600 9px/1.1 var(--font);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.record-field strong,
.record-field select {
  color: var(--fg);
  font: 600 13px/1.25 var(--font);
}
.record-field strong {
  max-width: 14ch;
  overflow: hidden;
  text-overflow: ellipsis;
}
.record-field select {
  padding: 0;
  border: 0;
  background: transparent;
}

.library,
.workspace,
.assistant {
  min-width: 0;
  min-height: 0;
}
.library,
.assistant,
.detail {
  border: var(--dock-line);
  border-radius: var(--dock-radius);
  box-shadow: var(--dock-shadow);
  overflow: hidden;
}
.library {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  margin: var(--dock-inset) 0 var(--dock-inset) var(--dock-inset);
  background: var(--bg);
  border-right: var(--divider);
}
.library-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 41px;
  padding: 4px 6px;
  border-bottom: 1px solid var(--line);
}
.library-closed .library-bar {
  padding-inline: 5px;
  border-bottom: 0;
}
.library-toggle {
  width: 24px;
  height: 24px;
  margin-left: auto;
  padding: 0;
  line-height: 1;
}
.library-body {
  overflow-y: auto;
}
.library-body :deep(.skill-browser),
.library-body :deep(.sample-browser),
.library-body :deep(.generate-panel) {
  border: 0;
  border-radius: 0;
}
.library-error {
  margin: 0;
  padding: 8px 14px;
  color: var(--warning);
}

.tabs {
  display: inline-flex;
  gap: 2px;
}
.tabs button {
  padding: 3px 10px;
  border-color: transparent;
  background: transparent;
  color: var(--muted);
  font-weight: 600;
  white-space: nowrap;
}
.library-bar .tabs button {
  padding-inline: 4px;
}
.tabs button:hover {
  color: var(--fg);
}
.tabs button[aria-pressed='true'] {
  color: var(--bg);
  background: var(--selected);
  border-color: var(--selected);
}

.workspace {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  padding-inline: var(--dock-inset);
}
.arrangement {
  min-height: 0;
  overflow-y: auto;
  background: var(--canvas-rule), var(--canvas);
}
.arrangement :deep(.timeline) {
  border: 0;
  border-radius: 0;
}

.detail {
  --detail-height: clamp(300px, 50vh, 600px);
  position: relative;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  margin-bottom: var(--dock-inset);
  background: var(--bg);
  border-top: var(--divider);
}
.detail.open {
  height: var(--detail-height);
}
.detail-resize {
  position: absolute;
  inset: -4px 0 auto;
  z-index: 4;
  height: 8px;
  cursor: row-resize;
  touch-action: none;
}
.detail-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 40px;
  padding: 4px 12px;
}
.detail.open .detail-bar {
  border-bottom: 1px solid var(--line);
}
.detail-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  padding: 4px 0;
  border: 0;
  background: transparent;
  text-align: left;
}
.detail-kind {
  color: var(--muted);
  font: 600 10px/1 var(--mono);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.detail[data-kind='skill'] .detail-kind {
  color: var(--skill);
}
.detail-heading strong {
  overflow: hidden;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail-track,
.detail-hint {
  overflow: hidden;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail-hint {
  min-width: 0;
}
.detail-toggle {
  flex: none;
  margin-left: auto;
  font-weight: 600;
}
.detail-body {
  /* The bar, the roll's toolbar, ruler and footer, and the velocity lane take the rest. */
  --note-grid-height: max(133px, calc(var(--detail-height) - 258px));
  min-height: 0;
  overflow: auto;
  background: var(--bg);
}
.detail-body :deep(.roll),
.detail-body :deep(.skill-panel),
.detail-body :deep(.notation),
.detail-body :deep(.plugin-picker),
.detail-body :deep(.plugin-params) {
  border: 0;
  border-radius: 0;
}
/* The bar above already names the region and the track. */
.detail-body :deep(.roll > .title-row),
.detail-body :deep(.plugin-picker .track-select) {
  display: none;
}
.score-menu {
  position: relative;
}
.score-menu summary {
  cursor: pointer;
}
.score-parts {
  position: absolute;
  z-index: 5;
  display: grid;
  gap: 6px;
  inset-inline-start: 0;
  width: max-content;
  max-width: min(260px, 75vw);
  max-height: 40vh;
  overflow: auto;
  padding: 10px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}

.assistant {
  display: flex;
  flex-direction: column;
  margin: var(--dock-inset) var(--dock-inset) var(--dock-inset) 0;
  background: var(--bg);
  border-left: var(--divider);
}
.assistant > :deep(.ai-panel) {
  flex: 1 1 0;
  height: auto;
  min-height: 0;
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
</style>
