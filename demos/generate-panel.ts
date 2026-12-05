// Exercise the three host outcomes locally. A successful mock adds an AudioRef to
// the fixture timeline; no provider, credentials or audio download are involved.
import { createApp, h, onBeforeUnmount, ref, shallowRef } from 'vue';
import { generatedAudioTransaction, generationRange } from '../src/app/generate.ts';
import '../src/app/tokens.css';
import GeneratePanel from '../src/app/views/GeneratePanel.vue';
import TimelineView from '../src/app/views/TimelineView.vue';
import { demoProject } from '../src/core/fixtures.ts';
import { createStore } from '../src/core/store.ts';

createApp({
  setup() {
    const store = createStore(demoProject);
    const project = shallowRef(store.project);
    const session = shallowRef(store.session);
    const mode = ref('success');
    const busy = ref(false);
    const error = ref('');
    const unsubscribe = store.subscribe(() => {
      project.value = store.project;
      session.value = store.session;
    });
    onBeforeUnmount(unsubscribe);

    async function generate(prompt: string) {
      if (busy.value || mode.value === 'browser') return;
      const range = generationRange(project.value);
      const track = session.value.selection.tracks[0];
      busy.value = true;
      error.value = '';
      await new Promise((resolve) => window.setTimeout(resolve, 1500));
      if (mode.value === 'missing-key') {
        error.value = 'FAL_KEY is not set. Set it in the shell that runs vp run app.';
      } else {
        const tx = generatedAudioTransaction(store.project, range, track, prompt, {
          file: 'audio/mock-loop.wav',
          durationSec: Math.max(5, range.durationSec),
        });
        const result = store.commit(tx);
        if (!result.ok) error.value = result.error.message;
      }
      busy.value = false;
    }

    return () => [
      h('header', { class: 'demo-header' }, [
        h('h1', 'Loop generation demo'),
        h('div', { class: 'demo-settings' }, [
          h('label', [
            'Mock host',
            h(
              'select',
              {
                value: mode.value,
                disabled: busy.value,
                onChange(event: Event) {
                  mode.value = (event.target as HTMLSelectElement).value;
                  error.value = '';
                },
              },
              [
                h('option', { value: 'success' }, 'Return audio'),
                h('option', { value: 'missing-key' }, 'Missing key'),
                h('option', { value: 'browser' }, 'Browser'),
              ],
            ),
          ]),
          h(
            'button',
            { type: 'button', disabled: !store.history.length, onClick: store.undo },
            'Undo',
          ),
        ]),
      ]),
      h(GeneratePanel, {
        available: mode.value !== 'browser',
        busy: busy.value,
        rangeLabel: generationRange(project.value).label,
        error: error.value,
        onGenerate: generate,
      }),
      h(TimelineView, {
        project: project.value,
        session: session.value,
        onSession: store.setSession,
        onTransaction: store.commit,
        onSeek: (playhead) => store.setSession({ playhead }),
      }),
    ];
  },
}).mount('#generate-demo');
