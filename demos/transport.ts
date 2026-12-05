// An isolated host for the transport view. Keep session changes and project snapshots
// in memory so edits, undo and redo can be tried without opening the app or an engine.
import { createApp, h, reactive, ref, shallowRef } from 'vue';
import TransportBar from '../src/app/views/TransportBar.vue';
import '../src/app/tokens.css';
import { demoProject } from '../src/core/fixtures.ts';
import type { HistoryStep, Transaction } from '../src/core/ops.ts';
import { emptySession, type Project } from '../src/core/schema.ts';

const session = reactive(emptySession());
const changes = shallowRef<{ project: Project; step: HistoryStep }[]>([]);
const cursor = ref(0);
let nextStepId = 1;

const currentProject = () => changes.value[cursor.value - 1]?.project ?? demoProject;

const log = document.querySelector<HTMLUListElement>('#events')!;
const emptyLog = document.querySelector<HTMLElement>('#empty-log')!;

function showEvent(name: string, value?: unknown) {
  emptyLog.hidden = true;
  const row = document.createElement('li');
  const event = document.createElement('strong');
  event.textContent = name;
  row.append(event);
  if (value !== undefined) {
    const payload = document.createElement('code');
    payload.textContent = JSON.stringify(value);
    row.append(payload);
  }
  log.prepend(row);
}

function onTransaction(tx: Transaction) {
  showEvent('transaction', tx);
  let project = currentProject();
  for (const op of tx.ops) {
    if (op.op !== 'setProject') return;
    project = {
      ...project,
      tempoBpm: op.tempoBpm ?? project.tempoBpm,
      loop: { ...project.loop, ...op.loop },
    };
  }
  const step = {
    id: nextStepId++,
    author: tx.author,
    label: tx.label ?? 'Change project',
    at: Date.now(),
  };
  changes.value = [...changes.value.slice(0, cursor.value), { project, step }];
  cursor.value = changes.value.length;
}

createApp({
  setup() {
    return () =>
      h(TransportBar, {
        project: currentProject(),
        session,
        engine: 'fake',
        history: changes.value.slice(0, cursor.value).map(({ step }) => step),
        canUndo: cursor.value > 0,
        canRedo: cursor.value < changes.value.length,
        onPlay() {
          session.playing = true;
          showEvent('play');
        },
        onStop() {
          session.playing = false;
          session.recording = false;
          showEvent('stop');
        },
        onRecord(on: boolean) {
          session.recording = on;
          showEvent('record', on);
        },
        onSeek(ticks: number) {
          session.playhead = ticks;
          showEvent('seek', ticks);
        },
        onTransaction,
        onUndo() {
          if (cursor.value > 0) cursor.value--;
          showEvent('undo');
        },
        onRedo() {
          if (cursor.value < changes.value.length) cursor.value++;
          showEvent('redo');
        },
        onSave() {
          showEvent('save');
        },
      });
  },
}).mount('#transport');
