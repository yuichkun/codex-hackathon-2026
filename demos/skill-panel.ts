// Exercise every declared skill control against the shared demo project's pulse region.
// Reflect edits locally so the panel and event log can be used without the skill runtime.
import { createApp, h, ref } from 'vue';
import '../src/app/tokens.css';
import SkillPanel from '../src/app/views/SkillPanel.vue';
import { demoProject } from '../src/core/fixtures.ts';
import type { ControlValue, CurvePoint, SkillSource } from '../src/core/schema.ts';
import { barTicks } from '../src/core/time.ts';
import {
  choice,
  curve,
  number,
  pitch,
  pitchSet,
  seed,
  steps,
  text,
  toggle,
  xy,
} from '../src/skills/kit.ts';

const region = demoProject.tracks
  .flatMap((track) => track.regions)
  .find((item) => item.source.kind === 'skill');
if (region?.source.kind !== 'skill') throw new Error('The demo needs a skill region.');

const skill = {
  title: region.name ?? 'Pulse',
  description:
    'Build a repeating bass figure. Draw its density through the phrase, then shape the pitches and accents of each pulse.',
  controls: {
    density: number({
      group: 'Rhythm',
      label: 'Density',
      help: 'Sets the number of strokes in each beat.',
      min: 1,
      max: 8,
      step: 1,
      unit: 'per beat',
      default: 2,
    }),
    pattern: steps({
      group: 'Rhythm',
      label: 'Step pattern',
      help: 'Select the steps that play a note or add an accent.',
      rows: ['Pulse', 'Accent'],
      steps: 8,
      default: [
        [true, false, true, true, false, true, false, true],
        [true, false, false, false, false, true, false, false],
      ],
    }),
    pitch: pitch({
      group: 'Harmony',
      label: 'Root pitch',
      help: 'Sets the starting note of the bass figure.',
      min: 24,
      max: 84,
      default: 48,
    }),
    scale: pitchSet({
      group: 'Harmony',
      label: 'Pitch palette',
      help: 'Choose which pitch classes the pulses may visit.',
      default: [0, 3, 5, 7, 10],
    }),
    direction: choice({
      group: 'Harmony',
      label: 'Direction',
      help: 'Sets the order in which the figure visits the pitches.',
      options: ['Ascending', 'Descending', 'Alternating'],
      default: 'Alternating',
    }),
    feel: xy({
      group: 'Expression',
      label: 'Feel',
      help: 'Move across to loosen the timing and up to bring out the accents.',
      axes: ['Swing', 'Accent'],
      default: [0.32, 0.65],
    }),
    dynamics: curve({
      group: 'Expression',
      label: 'Velocity shape',
      help: 'Draw how the loudness changes over the region.',
      ends: ['Soft', 'Loud'],
      default: [0.22, 0.32, 0.56, 0.72, 0.58, 0.8, 0.91, 0.65],
    }),
    legato: toggle({
      group: 'Expression',
      label: 'Legato',
      help: 'Hold each note until the next pulse starts.',
      default: false,
    }),
    variation: seed({
      group: 'Variation',
      label: 'Variation seed',
      help: 'Choose a repeatable variation of the pulse.',
      default: region.source.seed,
    }),
    syllables: text({
      group: 'Variation',
      label: 'Accent syllables',
      help: 'Set the syllables used to articulate each stroke.',
      default: 'dum ta-ka dum',
    }),
  },
};

const initialSource: SkillSource = structuredClone(region.source);
const note = `${region.length / barTicks(demoProject.meter)} bars at ${demoProject.tempoBpm} BPM · ${demoProject.meter.numerator}/${demoProject.meter.denominator} time`;

createApp({
  setup() {
    const source = ref(initialSource);
    const detached = ref(false);
    const events = ref<string[]>([]);

    function record(name: string, ...args: unknown[]) {
      const line = `${name}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`;
      events.value = [line, ...events.value.slice(0, 11)];
    }

    function onValues(patch: Record<string, ControlValue>, options: { live: boolean }) {
      source.value = {
        ...source.value,
        values: { ...source.value.values, ...patch },
        touched: [...new Set([...source.value.touched, ...Object.keys(patch)])],
      };
      record('values', patch, options);
    }

    function onCurve(name: string, points: CurvePoint[] | null) {
      const curves = { ...source.value.curves };
      if (points === null) delete curves[name];
      else curves[name] = points;
      source.value = {
        ...source.value,
        curves,
        touched: [...new Set([...source.value.touched, name])],
      };
      record('curve', name, points);
    }

    function onDetach() {
      detached.value = true;
      record('detach');
    }

    return () =>
      h('main', { class: 'demo' }, [
        detached.value
          ? h('section', { class: 'detached' }, [
              h('strong', `${skill.title} detached`),
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => {
                    detached.value = false;
                  },
                },
                'Reattach',
              ),
            ])
          : h(SkillPanel, { skill, source: source.value, note, onValues, onCurve, onDetach }),
        h('section', { class: 'events', 'aria-labelledby': 'events-title' }, [
          h('h2', { id: 'events-title' }, 'Panel events'),
          h(
            'pre',
            events.value.length ? events.value.join('\n') : 'Adjust a control to see its event.',
          ),
        ]),
      ]);
  },
}).mount('#app');
