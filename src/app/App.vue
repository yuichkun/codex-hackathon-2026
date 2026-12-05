<!-- Hosts the arrangement, transport, skill controls and note editor for the current project. -->
<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue';
import { PPQ } from '../core/schema.ts';
import { getHost } from '../host/index.ts';
import { createAppState } from './app-state.ts';
import PianoRollView from './views/PianoRollView.vue';
import SkillBrowser from './views/SkillBrowser.vue';
import SkillPanel from './views/SkillPanel.vue';
import TimelineView from './views/TimelineView.vue';
import TransportBar from './views/TransportBar.vue';

const state = createAppState(getHost());
const { project, session, focusedRegion, history, canUndo, canRedo, engineKind, error } = state;
const { recordGrid } = state;
const { skills, focusedSkill, focusedSkillStatus, skillPanelEvents } = state;
const selectedTrack = computed(() =>
  project.value.tracks.find((track) => track.id === session.value.selection.tracks[0]),
);
const { scoreParts, scoreRegions } = state;
const editorViews = ['Piano roll', 'Notation'] as const;
const editorView = ref<(typeof editorViews)[number]>('Piano roll');
const NotationView = defineAsyncComponent(() => import('./views/NotationView.vue'));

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
    event.preventDefault();
    if (event.repeat) return;
    if (session.value.playing || session.value.recording) state.stop();
    else state.play();
  }
}

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => {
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
    <main>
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
      <TimelineView
        :project="project"
        :session="session"
        @transaction="state.commit"
        @session="state.setSession"
        @seek="state.seek"
      />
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
    </main>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
  </div>
</template>

<style scoped>
.studio {
  min-height: 100%;
  background: var(--panel);
}
.project-bar {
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
}
</style>
