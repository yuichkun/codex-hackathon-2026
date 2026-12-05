// A standalone host for the timeline. It updates local props and shows the transactions it receives.
import { createApp, h, shallowRef } from 'vue';
import TimelineView from '../src/app/views/TimelineView.vue';
import '../src/app/tokens.css';
import { demoProject } from '../src/core/fixtures.ts';
import type { Apply, Op, Transaction } from '../src/core/ops.ts';
import { emptySession, type Project, type Session, type Track } from '../src/core/schema.ts';
import { barTicks, ticksToSeconds } from '../src/core/time.ts';

// The shared apply implementation lands independently of this view.
const core = import.meta.glob<{ apply: Apply }>('../src/core/apply.ts', { eager: true });
const apply = core['../src/core/apply.ts']?.apply;

function nextId(project: Project, prefix: string): string {
  const n = project.nextId[prefix] ?? 1;
  project.nextId[prefix] = n + 1;
  return prefix + n;
}

function trackWithRegion(project: Project, region: string): Track | undefined {
  return project.tracks.find((track) => track.regions.some((item) => item.id === region));
}

// Only the intents emitted by TimelineView are needed until the shared core is available.
function applyDemoOp(project: Project, op: Op) {
  switch (op.op) {
    case 'setProject':
      Object.assign(project.loop, op.loop);
      return;
    case 'addTrack': {
      const id = nextId(project, 't');
      project.tracks.push({
        id,
        name: op.name ?? 'New track',
        volumeDb: 0,
        pan: 0,
        mute: false,
        solo: false,
        instrument: null,
        effects: [],
        regions: [],
        lines: [],
      });
      return;
    }
    case 'setTrack': {
      const track = project.tracks.find((item) => item.id === op.track);
      if (!track) throw new Error('Track no longer exists.');
      if (op.volumeDb !== undefined) track.volumeDb = op.volumeDb;
      if (op.mute !== undefined) track.mute = op.mute;
      if (op.solo !== undefined) track.solo = op.solo;
      if (op.name !== undefined) track.name = op.name;
      return;
    }
    case 'addNoteRegion': {
      const track = project.tracks.find((item) => item.id === op.track);
      if (!track) throw new Error('Track no longer exists.');
      track.regions.push({
        kind: 'notes',
        id: nextId(project, 'r'),
        start: op.start,
        length: op.length,
        name: op.name,
        mute: false,
        source: { kind: 'manual' },
        notes: [],
        controllers: [],
      });
      return;
    }
    case 'setRegion': {
      const track = trackWithRegion(project, op.region);
      const region = track?.regions.find((item) => item.id === op.region);
      if (!track || !region) throw new Error('Region no longer exists.');
      if (op.start !== undefined) region.start = op.start;
      if (op.length !== undefined) region.length = op.length;
      if (op.track !== undefined && op.track !== track.id) {
        const target = project.tracks.find((item) => item.id === op.track);
        if (!target) throw new Error('Destination track no longer exists.');
        track.regions = track.regions.filter((item) => item.id !== op.region);
        target.regions.push(region);
      }
      return;
    }
    case 'removeRegion':
      for (const track of project.tracks) {
        track.regions = track.regions.filter((item) => item.id !== op.region);
        for (const region of track.regions) {
          if (region.source.kind === 'skill') {
            region.source.material = region.source.material.filter((id) => id !== op.region);
          }
        }
      }
      return;
    default:
      throw new Error(`Unsupported timeline demo operation: ${op.op}`);
  }
}

const initial = structuredClone(demoProject);
const bar = barTicks(initial.meter);
const keys = initial.tracks[0]!;
const slot = nextId(initial, 's');
keys.effects.push({
  id: slot,
  plugin: { format: 'VST3', uid: 'demo-filter', name: 'Demo Filter' },
  params: { cutoff: 0.2 },
  bypass: false,
});
keys.lines.push(
  {
    target: { kind: 'param', slot, param: 'cutoff' },
    points: [
      { at: 0, value: 0.2 },
      { at: bar * 2, value: 0.85 },
      { at: bar * 4, value: 0.4 },
    ],
  },
  {
    target: { kind: 'controller', controller: 64 },
    points: [
      { at: 0, value: 0, shape: 'step' },
      { at: bar, value: 127, shape: 'step' },
      { at: bar * 3, value: 0 },
    ],
  },
);
// Add an audio example so all three clip styles are visible in the same demo.
keys.regions.push({
  id: nextId(initial, 'r'),
  name: 'Room tone',
  kind: 'audio',
  start: bar * 4,
  length: bar * 2,
  audio: { file: 'audio/room-tone.wav', durationSec: ticksToSeconds(bar * 2, initial.tempoBpm) },
  offsetSec: 0,
  gainDb: 0,
  mute: false,
  source: { kind: 'manual' },
});

const project = shallowRef(initial);
const session = shallowRef(emptySession());
const transactions = shallowRef<Transaction[]>([]);
const error = shallowRef('');

function receive(tx: Transaction) {
  transactions.value = [tx, ...transactions.value];
  try {
    if (apply) {
      const result = apply(project.value, tx);
      if (!result.ok) throw new Error(result.error.message);
      project.value = result.project;
    } else {
      const updated = structuredClone(project.value);
      for (const op of tx.ops) applyDemoOp(updated, op);
      project.value = updated;
    }
    error.value = '';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function updateSession(patch: Partial<Session>) {
  session.value = { ...session.value, ...patch };
}

createApp({
  setup: () => () => [
    h('header', { class: 'demo-heading' }, [
      h('h1', project.value.name),
      h(
        'span',
        { class: 'summary' },
        `${project.value.tempoBpm} BPM · ${project.value.meter.numerator}/${project.value.meter.denominator}`,
      ),
    ]),
    h(TimelineView, {
      project: project.value,
      session: session.value,
      onTransaction: receive,
      onSession: updateSession,
      onSeek: (playhead: number) => updateSession({ playhead }),
    }),
    h(
      'p',
      { class: 'guide' },
      'Double-click an empty lane to add a region. Drag a region to move it, drag its right edge to resize it, or select it and press Delete. Open automation on Keys to edit the volume, filter cutoff or sustain pedal.',
    ),
    h('section', { 'aria-label': 'Transaction inspector' }, [
      h('div', { class: 'inspector-heading' }, [
        h('h2', 'Transactions'),
        h('span', { class: 'count' }, `${transactions.value.length} received · newest first`),
      ]),
      error.value && h('p', { class: 'error', role: 'alert' }, error.value),
      h(
        'pre',
        { 'aria-label': 'Transaction JSON', tabindex: 0 },
        JSON.stringify(transactions.value, null, 2),
      ),
    ]),
  ],
}).mount('#demo');
