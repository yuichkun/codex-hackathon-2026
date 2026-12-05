<!-- Hosts the arrangement, transport, skill controls and note editor for the current project. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { getHost } from '../host/index.ts';
import { createAppState } from './app-state.ts';
import AiPanel from './views/AiPanel.vue';
import PianoRollView from './views/PianoRollView.vue';
import SkillBrowser from './views/SkillBrowser.vue';
import SkillPanel from './views/SkillPanel.vue';
import TimelineView from './views/TimelineView.vue';
import TransportBar from './views/TransportBar.vue';

const state = createAppState(getHost());
const { project, session, focusedRegion, history, canUndo, canRedo, engineKind, error } = state;
const { status, items, busy } = state.ai;
const editor = ref<HTMLElement>();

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

const { skills, focusedSkill, focusedSkillStatus, skillPanelEvents } = state;
const selectedTrack = computed(() =>
  project.value.tracks.find((track) => track.id === session.value.selection.tracks[0]),
);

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
    if (session.value.playing) state.stop();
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
    <main ref="editor">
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
      <PianoRollView
        v-if="focusedRegion"
        :key="focusedRegion.id"
        :project="project"
        :session="session"
        :region="focusedRegion"
        @transaction="state.commit"
        @session="state.setSession"
        @audition="state.audition"
      />
      <p v-else class="empty-editor">Select a note region to open the piano roll.</p>
    </main>
    <aside class="assistant">
      <AiPanel
        :status="status"
        :items="items"
        :busy="busy"
        @send="state.ai.send"
        @steer="state.ai.steer"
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
.assistant {
  height: clamp(320px, 70vh, 740px);
  margin: 12px 12px 12px 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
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
