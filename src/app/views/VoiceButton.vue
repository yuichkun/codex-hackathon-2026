<script setup lang="ts">
// Voice controls for the studio assistant. The caller owns the microphone,
// transcription session, and delivery of completed commands.
defineProps<{
  state: 'idle' | 'connecting' | 'listening';
  available: boolean;
  detail?: string;
  notice?: string;
  undelivered?: { text: string; uncertain: boolean };
  retryEnabled?: boolean;
  partial: string;
  level: number;
}>();
const emit = defineEmits<{ toggle: []; retry: [] }>();
</script>

<template>
  <section class="voice" aria-label="Voice input">
    <div class="controls">
      <button type="button" :disabled="state === 'idle' && !available" @click="emit('toggle')">
        {{ state === 'idle' ? 'Start voice input' : 'Stop voice input' }}
      </button>
      <span v-if="state !== 'idle'" class="status" role="status">
        {{ state === 'connecting' ? 'Connecting…' : 'Listening' }}
      </span>
      <meter
        v-if="state === 'listening'"
        aria-label="Microphone level"
        min="0"
        max="1"
        :value="level"
      ></meter>
    </div>
    <p class="disclosure">
      OpenAI transcribes your microphone audio. Each finished phrase goes to Codex as a command.
    </p>
    <p v-if="detail" class="notice" role="status">{{ detail }}</p>
    <p v-if="partial && state === 'listening'" class="partial">
      <span>Live transcript</span>{{ partial }}
    </p>
    <div v-if="undelivered" class="delivery">
      <p role="status">
        <strong>{{ undelivered.uncertain ? 'Delivery unconfirmed' : 'Not sent' }}</strong>
        <span v-if="undelivered.uncertain"
          >Codex may have received this command. Retrying could send it twice.</span
        >
        <span v-else>Codex could not accept this command.</span>
      </p>
      <p class="saved-command" tabindex="0" aria-label="Voice command">{{ undelivered.text }}</p>
      <button type="button" :disabled="!retryEnabled" @click="emit('retry')">
        Retry voice command
      </button>
    </div>
  </section>
  <Teleport to="body">
    <div v-if="notice" class="voice-toast" role="status">
      <span>{{ notice }}</span>
    </div>
  </Teleport>
</template>

<style scoped>
.voice {
  min-width: 0;
  padding: 10px 14px;
  border-top: 1px solid var(--line);
  background: var(--panel);
  color: var(--fg);
  font: 13px/1.45 var(--font);
  letter-spacing: normal;
  text-align: left;
  text-transform: none;
  overflow-wrap: anywhere;
}
.controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
button {
  min-height: 32px;
  font-weight: 600;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--human);
  outline-offset: 2px;
}
.status {
  color: var(--human);
  font: 600 12px var(--mono);
}
meter {
  width: 4rem;
  accent-color: var(--human);
}
p {
  margin: 6px 0 0;
}
.disclosure {
  font-size: 12px;
}
.notice {
  color: var(--warning);
}
.partial {
  max-height: 5.5em;
  overflow-y: auto;
  padding: 7px 10px;
  border-left: 2px solid var(--human);
  background: var(--bg);
  user-select: text;
}
.partial span {
  display: block;
  color: var(--human);
  font: 600 11px/1.5 var(--mono);
}
.delivery {
  margin-top: 8px;
}
.delivery strong {
  display: block;
  color: var(--warning);
}
.saved-command {
  max-height: 5.5em;
  overflow-y: auto;
  margin-block: 6px;
  padding: 4px 8px;
  border-inline-start: 2px solid var(--human);
  background: var(--bg);
  white-space: pre-wrap;
  user-select: text;
}
.voice-toast {
  position: fixed;
  inset-inline-end: 16px;
  inset-block-end: 16px;
  z-index: 10;
  display: flex;
  align-items: baseline;
  gap: 7px;
  max-width: min(24rem, calc(100vw - 32px));
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--bg);
  color: var(--fg);
  font: 12px/1.45 var(--font);
  pointer-events: none;
}
.voice-toast::before {
  content: '';
  flex: 0 0 6px;
  height: 6px;
  align-self: start;
  margin-top: 5px;
  border-radius: 50%;
  background: var(--ai);
}
.voice-toast span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
</style>
