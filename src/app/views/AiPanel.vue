<script setup lang="ts">
// Shows a conversation and its live activity. The caller owns the conversation,
// host connection, and running request, including when it is safe to send.
import { computed, onMounted, onUpdated, ref } from 'vue';
import type { AiStatus } from '../../host/api.ts';
import type { AiItem } from './ai-items.ts';

const props = defineProps<{ status: AiStatus | null; items: AiItem[]; busy: boolean }>();
const emit = defineEmits<{
  send: [text: string];
  steer: [text: string];
  stop: [];
  model: [id: string];
}>();
const draft = ref('');
const history = ref<HTMLElement | null>(null);
let followTail = true;
const ready = computed(() => props.status?.state === 'ready');
const statusLabels = {
  off: 'AI is off',
  starting: 'Starting',
  ready: 'Ready',
  signin: 'Sign-in required',
  error: 'Connection error',
};
const statusText = computed(() => {
  if (!props.status) return 'AI unavailable';
  if (ready.value && props.busy) return 'Working';
  return statusLabels[props.status.state];
});

const activity = computed(() => {
  const id = props.items.at(-1)?.id;
  return props.items.findLast((item) => item.kind === 'activity' && item.id === id);
});
const transcript = computed(() => props.items.filter((item) => item.kind !== 'activity'));

function onScroll() {
  const el = history.value;
  if (el) followTail = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}
function scrollToLatest() {
  const el = history.value;
  if (el && followTail) el.scrollTop = el.scrollHeight;
}
onMounted(scrollToLatest);
onUpdated(scrollToLatest);

function submit() {
  const text = draft.value.trim();
  if (!ready.value || !text) return;
  if (props.busy) emit('steer', text);
  else emit('send', text);
  followTail = true;
  draft.value = '';
}

function onEnter(event: KeyboardEvent) {
  if (event.isComposing || event.shiftKey) return;
  event.preventDefault();
  submit();
}
</script>

<template>
  <section class="ai-panel" aria-label="Studio assistant">
    <header class="panel-header">
      <h2>Studio assistant</h2>
      <span class="status" :class="{ working: busy && ready }" role="status">
        {{ statusText }}
      </span>
      <select
        v-if="status?.models?.length"
        class="model"
        aria-label="Model"
        :value="status.model ?? ''"
        :disabled="busy"
        @change="emit('model', ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="option in status.models" :key="option.id" :value="option.id">
          {{ option.name }}
        </option>
      </select>
    </header>

    <div v-if="status?.detail && !ready" class="notice" role="status">{{ status.detail }}</div>
    <section v-if="busy || activity" class="activity" aria-live="polite">
      <div class="caption">{{ busy ? 'Current activity' : 'Last activity' }}</div>
      <p>{{ activity?.kind === 'activity' ? activity.text : 'Waiting for the assistant…' }}</p>
    </section>

    <div ref="history" class="transcript" role="log" aria-label="Conversation" @scroll="onScroll">
      <div v-if="!transcript.length && ready && !busy" class="empty">No messages yet.</div>
      <template v-for="item in transcript" :key="item.key">
        <div v-if="item.kind === 'human' || item.kind === 'ai'" class="message" :class="item.kind">
          <div class="caption">{{ item.kind === 'human' ? 'You' : 'Assistant' }}</div>
          <p>{{ item.text }}<span v-if="item.kind === 'ai' && item.partial" class="cursor" /></p>
        </div>
        <div v-else-if="item.kind === 'tool'" class="tool">
          <div class="tool-result">
            <code>{{ item.name }}</code>
            <span>{{ item.ok ? 'Succeeded' : 'Failed' }}</span>
          </div>
          <p>{{ item.summary }}</p>
        </div>
        <p v-else-if="item.kind === 'done'" class="outcome">
          {{
            { completed: 'Completed', interrupted: 'Stopped', failed: 'Request failed' }[
              item.status
            ]
          }}
          <span v-if="item.error"> · {{ item.error }}</span>
        </p>
      </template>
    </div>

    <form class="composer" @submit.prevent="submit">
      <label class="caption">
        {{ busy ? 'Additional direction' : 'Message' }}
        <textarea
          v-model="draft"
          rows="2"
          :disabled="!ready"
          :placeholder="busy ? 'Guide this request…' : 'Ask about your music…'"
          @keydown.enter="onEnter"
        />
      </label>
      <div class="actions">
        <button v-if="busy" type="button" @click="emit('stop')">Stop</button>
        <button class="primary" type="submit" :disabled="!ready || !draft.trim()">
          {{ busy ? 'Steer' : 'Send' }}
        </button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.ai-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
  color: var(--fg);
  font: 14px/1.45 var(--font);
  letter-spacing: normal;
  text-transform: none;
  text-align: left;
  user-select: text;
  overflow-wrap: anywhere;
}
.panel-header,
.tool-result,
.actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}
.panel-header {
  padding: 16px 18px;
  border-bottom: 1px solid var(--line);
}
h2,
p {
  margin: 0;
}
h2 {
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.025em;
}
.status,
.tool-result span,
.outcome {
  font: 11px/1.5 var(--mono);
}
.status::before {
  content: '●';
  margin-right: 6px;
}
.working,
.ai .caption {
  color: var(--ai);
}
.notice {
  padding: 12px 18px;
  color: var(--warning);
}
.activity {
  padding: 16px 18px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}
.activity p {
  margin-top: 5px;
  font-size: 20px;
  font-weight: 550;
  line-height: 1.25;
  letter-spacing: -0.025em;
}
.caption {
  font: 600 10px/1.5 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.09em;
}
.transcript {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 18px 12px;
}
.empty,
.outcome {
  color: var(--fg);
  opacity: 0.72;
  margin-top: 12px;
}
.message {
  padding: 14px 0 6px;
}
.message p,
.tool p,
.notice {
  white-space: pre-wrap;
}
.message p {
  margin-top: 4px;
}
.human .caption {
  color: var(--human);
}
.cursor {
  display: inline-block;
  width: 2px;
  height: 1em;
  margin-left: 2px;
  background: var(--ai);
  vertical-align: text-bottom;
}
.tool {
  margin-top: 10px;
  padding: 7px 10px;
  border-left: 2px solid var(--ai);
  background: var(--panel);
}
.tool-result {
  color: var(--ai);
}
.tool-result code {
  font: 600 12px/1.5 var(--mono);
}
.tool p {
  margin-top: 3px;
  font-size: 13px;
}
.composer {
  padding: 12px 18px 16px;
  border-top: 1px solid var(--line);
}
textarea {
  display: block;
  width: 100%;
  margin: 6px 0 8px;
  padding: 8px 10px;
  resize: none;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  font: 14px/1.4 var(--font);
  background: var(--bg);
  color: var(--fg);
}
.actions {
  justify-content: flex-end;
}
button {
  min-height: 32px;
}
.primary {
  background: var(--fg);
  color: var(--bg);
  border-color: var(--fg);
}
button:disabled {
  opacity: 0.48;
  cursor: default;
}
button:focus-visible,
textarea:focus-visible {
  outline: 2px solid var(--human);
  outline-offset: 2px;
}
</style>
