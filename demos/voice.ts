// Drives the production controls and corner notifications with a scripted voice
// command. All levels, transcript fragments and assistant activity are local.
import { createApp, h, ref } from 'vue';
import VoiceButton from '../src/app/views/VoiceButton.vue';
import { demoProject } from '../src/core/fixtures.ts';
import '../src/app/tokens.css';

const state = ref<'idle' | 'connecting' | 'listening'>('idle');
const partial = ref('');
const level = ref(0);
const notice = ref('');
const track = demoProject.tracks[0]!.name;
const phrase = `Bring up the ${track} in the chorus`;
let timers: number[] = [];

function toggle() {
  for (const timer of timers) window.clearTimeout(timer);
  timers = [];
  if (state.value !== 'idle') {
    state.value = 'idle';
    partial.value = '';
    level.value = 0;
    notice.value = '';
    return;
  }
  state.value = 'connecting';
  timers = [
    window.setTimeout(() => {
      state.value = 'listening';
      partial.value = 'Bring up';
      level.value = 0.35;
    }, 350),
    window.setTimeout(() => {
      partial.value = phrase;
      level.value = 0.7;
      notice.value = `Heard “${phrase}”`;
    }, 1000),
    window.setTimeout(() => {
      partial.value = '';
      level.value = 0;
      notice.value = `Adjusting the ${track} track…`;
    }, 4500),
    window.setTimeout(() => {
      notice.value = 'Done';
    }, 7000),
    window.setTimeout(() => {
      notice.value = '';
    }, 9500),
  ];
}

createApp({
  setup: () => () =>
    h(VoiceButton, {
      state: state.value,
      available: true,
      partial: partial.value,
      level: level.value,
      notice: notice.value,
      onToggle: toggle,
    }),
}).mount('#voice');
