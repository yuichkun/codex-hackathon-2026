<script setup lang="ts">
// The app's frame: where each view sits. The views themselves are separate components in
// src/app/views/, each written against the contracts and tried on its own demo page (demos/).
// Wiring the views to the store, the engine and the host is one task of its own; until then this
// frame only shows where things go.
</script>

<template>
  <div class="frame">
    <header class="area transport">Transport</header>
    <main class="area timeline">Timeline</main>
    <section class="area editor">Piano roll · Notation</section>
    <aside class="area skill">Skill</aside>
    <aside class="area ai">AI</aside>
  </div>
</template>

<style scoped>
.frame {
  display: grid;
  grid-template:
    'transport transport transport' 48px
    'timeline timeline ai' minmax(160px, 1fr)
    'editor skill ai' minmax(200px, 1.2fr)
    / minmax(0, 1fr) 320px 340px;
  height: 100vh;
  gap: 1px;
  background: var(--line);
}
.area {
  background: var(--bg);
  color: var(--muted);
  padding: 12px;
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.transport {
  grid-area: transport;
}
.timeline {
  grid-area: timeline;
}
.editor {
  grid-area: editor;
}
.skill {
  grid-area: skill;
}
.ai {
  grid-area: ai;
}
</style>
