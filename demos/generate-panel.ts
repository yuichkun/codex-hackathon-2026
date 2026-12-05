// Restyle fixture audio through a local mock and place its result in the editable
// timeline. No audio leaves the page and no credentials are needed.
import { computed, createApp, h, onBeforeUnmount, ref, shallowRef } from 'vue';
import {
  restyleTarget,
  restyleTransaction,
  type RestyleIntent,
  type RestylePhase,
} from '../src/app/generate.ts';
import '../src/app/fonts.ts';
import '../src/app/tokens.css';
import GeneratePanel from '../src/app/views/GeneratePanel.vue';
import TimelineView from '../src/app/views/TimelineView.vue';
import { demoProject } from '../src/core/fixtures.ts';
import { createStore } from '../src/core/store.ts';

createApp({
  setup() {
    const store = createStore(demoProject);
    store.setSession({
      selection: { ...store.session.selection, tracks: ['t1'], regions: ['r1'] },
    });
    const project = shallowRef(store.project);
    const session = shallowRef(store.session);
    const mode = ref('success');
    const phase = ref<RestylePhase>('idle');
    const error = ref('');
    const target = computed(() => restyleTarget(project.value, session.value.selection.regions[0]));
    const busy = computed(() => phase.value === 'rendering' || phase.value === 'generating');
    const unsubscribe = store.subscribe(() => {
      project.value = store.project;
      session.value = store.session;
    });
    onBeforeUnmount(unsubscribe);

    async function restyle(intent: RestyleIntent) {
      const source = target.value;
      if (
        !source ||
        source.tooLong ||
        busy.value ||
        mode.value === 'browser' ||
        (intent.kind === 'repaint' && !source.repaint)
      )
        return;
      error.value = '';
      phase.value = 'rendering';
      await new Promise((resolve) => window.setTimeout(resolve, 400));
      phase.value = 'generating';
      await new Promise((resolve) => window.setTimeout(resolve, 1500));
      if (mode.value === 'missing-key') {
        error.value = 'FAL_KEY is not set. Set it in the shell that runs vp run app.';
        phase.value = 'idle';
        return;
      }
      const result = store.commit(
        restyleTransaction(store.project, source, intent.prompt, {
          file: 'audio/mock-restyle.mp3',
          durationSec: source.durationSec,
        }),
      );
      if (result.ok) phase.value = 'done';
      else {
        error.value = result.error.message;
        phase.value = 'idle';
      }
    }

    return () => [
      h('header', { class: 'demo-header' }, [
        h('h1', 'Restyle demo'),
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
                  phase.value = 'idle';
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
            {
              type: 'button',
              disabled: !store.history.length,
              onClick() {
                store.undo();
                phase.value = 'idle';
              },
            },
            'Undo',
          ),
        ]),
      ]),
      h('div', { class: 'demo-workspace' }, [
        h(GeneratePanel, {
          target: target.value,
          available: mode.value !== 'browser',
          phase: phase.value,
          error: error.value,
          onRestyle: restyle,
        }),
        h(TimelineView, {
          project: project.value,
          session: session.value,
          onSession: store.setSession,
          onTransaction: store.commit,
          onSeek: (playhead) => store.setSession({ playhead }),
        }),
      ]),
    ];
  },
}).mount('#generate-demo');
