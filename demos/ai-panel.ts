// Streams a scripted conversation about the demo project's pulse track. This page owns the
// event history so the panel can exercise its normal send, steer and stop events.
import { computed, createApp, h, ref } from 'vue';
import AiPanel from '../src/app/views/AiPanel.vue';
import { toAiItems, type AiInputEvent } from '../src/app/views/ai-items.ts';
import { demoProject } from '../src/core/fixtures.ts';
import type { AiEvent, AiStatus } from '../src/host/api.ts';
import '../src/app/tokens.css';

const track = demoProject.tracks.find((entry) =>
  entry.regions.some((region) => region.source.kind === 'skill'),
)!;
const region = track.regions.find((entry) => entry.source.kind === 'skill')!;
const prompt = `How does the ${track.name} track change over the loop?`;
const reply = 'The pulse starts sparse and gets denser toward the end of the loop.';
const connection = document.querySelector<HTMLSelectElement>('#connection')!;
const replay = document.querySelector<HTMLButtonElement>('#replay')!;

const history = ref<AiInputEvent[]>([]);
// Ready, with a choice of models as the Mac app reports it.
const ready = (model = 'gpt-6.2-sol'): AiStatus => ({
  state: 'ready',
  model,
  models: [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' },
    { id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna' },
  ],
});
const status = ref<AiStatus | null>(ready());
const items = computed(() => toAiItems(history.value));
const busy = ref(false);
let request = 0;
let timer: number | undefined;

function play(events: AiEvent[]) {
  window.clearTimeout(timer);
  let index = 0;
  function next() {
    const event = events[index++];
    if (!event) return;
    history.value.push(event);
    if (event.kind === 'done') {
      busy.value = false;
      return;
    }
    timer = window.setTimeout(next, 1050);
  }
  next();
}

function send(text: string) {
  if (busy.value || status.value?.state !== 'ready') return;
  const id = String(++request);
  busy.value = true;
  history.value.push({ id, kind: 'human', text }, { id, kind: 'started' });
  play([
    { id, kind: 'activity', text: 'Reading the arrangement' },
    {
      id,
      kind: 'tool',
      name: 'get_project',
      ok: true,
      summary: `${demoProject.tracks.length} tracks · ${demoProject.bars} bars · ${demoProject.tempoBpm} BPM`,
    },
    { id, kind: 'activity', text: `Following the density curve on ${track.name}` },
    { id, kind: 'tool', name: 'get_region', ok: true, summary: region.name ?? region.id },
    { id, kind: 'delta', text: 'The pulse starts sparse' },
    { id, kind: 'delta', text: ' and gets denser toward the end of the loop.' },
    { id, kind: 'message', text: reply },
    { id, kind: 'done', status: 'completed' },
  ]);
}

function steer(text: string) {
  if (!busy.value) return;
  const id = String(request);
  history.value.push({ id, kind: 'human', text });
  play([
    { id, kind: 'activity', text: 'Reading your additional direction' },
    { id, kind: 'message', text: 'I received your direction for the pulse track.' },
    { id, kind: 'done', status: 'completed' },
  ]);
}

function stop() {
  window.clearTimeout(timer);
  if (busy.value) {
    history.value.push({ id: String(request), kind: 'done', status: 'interrupted' });
    busy.value = false;
  }
}

function restart() {
  stop();
  history.value = [];
  connection.value = 'ready';
  status.value = ready();
  send(prompt);
}

connection.addEventListener('change', () => {
  stop();
  if (connection.value === 'none') status.value = null;
  else if (connection.value === 'signin') {
    status.value = { state: 'signin', detail: 'Sign in to Codex on this Mac to continue.' };
  } else status.value = ready();
});
replay.addEventListener('click', restart);

createApp({
  setup: () => () =>
    h(AiPanel, {
      items: items.value,
      status: status.value,
      busy: busy.value,
      onSend: send,
      onSteer: steer,
      onStop: stop,
      onModel: (id: string) => {
        status.value = ready(id);
      },
    }),
}).mount('#panel');

restart();
