// Show the written phrase from the shared demo project. Move the session playhead
// by measure to try the score's playback indicator independently of the transport.
import { createApp, h, reactive } from 'vue';
import NotationView from '../src/app/views/NotationView.vue';
import '../src/app/tokens.css';
import { demoProject } from '../src/core/fixtures.ts';
import { emptySession, type NoteRegion } from '../src/core/schema.ts';
import { barTicks } from '../src/core/time.ts';

const regions = demoProject.tracks
  .flatMap((track) => track.regions)
  .filter((region): region is NoteRegion => region.kind === 'notes' && region.id === 'r1');
const session = reactive(emptySession());
session.focusedRegion = 'r1';
const bar = barTicks(demoProject.meter);
const region = regions[0]!;
const start = Math.floor(region.start / bar);
const end = Math.ceil((region.start + region.length) / bar);
const measures = Array.from({ length: end - start }, (_, i) => start + i);

createApp({
  render: () => [
    h(NotationView, { project: demoProject, regions, session }),
    h('div', { class: 'playhead', role: 'group', 'aria-label': 'Move playhead to measure' }, [
      h('span', 'Move playhead'),
      ...measures.map((i) =>
        h(
          'button',
          {
            type: 'button',
            'aria-label': `Measure ${i + 1}`,
            'aria-pressed': Math.floor(session.playhead / bar) === i,
            onClick: () => {
              session.playhead = i * bar;
            },
          },
          i + 1,
        ),
      ),
    ]),
  ],
}).mount('#notation-demo');
