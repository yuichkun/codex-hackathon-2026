// Synthesize the catalog in memory so preview and placement can share the same original WAV bytes.
import { createApp, h, onBeforeUnmount, shallowRef } from 'vue';
import '../src/app/tokens.css';
import SampleBrowser from '../src/app/views/SampleBrowser.vue';
import { useSampleBrowser } from '../src/app/views/samples/browser.ts';
import { createSampleActions } from '../src/app/views/samples/place.ts';
import { demoProject } from '../src/core/fixtures.ts';
import { createStore } from '../src/core/store.ts';
import { barTicks } from '../src/core/time.ts';
import type { HostSamples, SampleInfo } from '../src/host/api.ts';
import { createBrowserHost } from '../src/host/browser.ts';

const samples: SampleInfo[] = [
  {
    id: 'kick',
    name: 'Pocket kick loop.wav',
    path: 'drums/Pocket kick loop.wav',
    kind: 'drums',
    tags: ['loop', 'warm'],
    bpm: 90,
    seconds: (4 * 60) / 90,
  },
  {
    id: 'bass',
    name: 'Low tide.wav',
    path: 'bass/Low tide.wav',
    kind: 'bass',
    tags: ['loop', 'synth'],
    bpm: 120,
    key: 'Dm',
    seconds: 2,
  },
  {
    id: 'bell',
    name: 'Glass chime.wav',
    path: 'keys/Glass chime.wav',
    kind: 'keys',
    tags: ['one-shot', 'bright'],
    key: 'C',
    seconds: 1.25,
  },
];

function makeWave(sample: SampleInfo) {
  const rate = 16000;
  const frames = Math.round(rate * sample.seconds);
  const bytes = new Uint8Array(44 + frames * 2);
  const header = new DataView(bytes.buffer);
  const encoder = new TextEncoder();
  bytes.set(encoder.encode('RIFF'));
  header.setUint32(4, bytes.length - 8, true);
  bytes.set(encoder.encode('WAVEfmt '), 8);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  bytes.set(encoder.encode('data'), 36);
  header.setUint32(40, frames * 2, true);
  const tau = 2 * Math.PI;
  for (let frame = 0; frame < frames; frame++) {
    const time = frame / rate;
    const beat = sample.bpm ? time % (60 / sample.bpm) : time;
    let amplitude;
    if (sample.id === 'kick') {
      const phase = 45 * beat + 1.4 * (1 - Math.exp(-40 * beat));
      amplitude = Math.sin(tau * phase) * Math.exp(-12 * beat);
    } else if (sample.id === 'bass') {
      const frequency = [73.42, 87.31, 98, 110][Math.floor(time * 2) % 4]!;
      amplitude = Math.sin(tau * frequency * beat) * Math.exp(-6 * beat);
    } else {
      const tone = Math.sin(tau * 523.25 * time) + 0.3 * Math.sin(tau * 1321 * time);
      amplitude = tone * Math.exp(-4 * time);
    }
    const fade = Math.min(1, beat * 250, (sample.seconds - time) * 100);
    header.setInt16(44 + frame * 2, Math.round(11000 * amplitude * fade), true);
  }
  return bytes;
}

const waves = new Map(samples.map((sample) => [sample.id, makeWave(sample)]));
const store = createStore(demoProject);
const track = demoProject.tracks[0]!;
store.setSession({
  playhead: barTicks(demoProject.meter),
  selection: { ...store.session.selection, tracks: [track.id] },
});
const catalog: HostSamples = {
  list: async () => samples,
  onChange: () => () => {},
  bytes: async (id) => {
    const bytes = waves.get(id);
    if (!bytes) throw new Error('Unknown demo sample.');
    return bytes;
  },
};
const host = { storage: createBrowserHost().storage, samples: catalog };
const actions = createSampleActions(host, store, () => store.project.name);

createApp({
  setup() {
    const project = shallowRef(store.project);
    const unsubscribe = store.subscribe(() => (project.value = store.project));
    onBeforeUnmount(unsubscribe);
    const browser = useSampleBrowser(catalog, actions, () => store.session);

    return () => {
      const regions = project.value.tracks[0]!.regions.filter((region) => region.kind === 'audio');
      return [
        h(SampleBrowser, {
          samples: browser.samples.value,
          track: track.name,
          previewing: browser.previewing.value,
          onPreview: browser.preview,
          onPlace: browser.place,
        }),
        h('section', { class: 'placement', 'aria-label': 'Placed samples' }, [
          h(
            'p',
            { role: 'status' },
            regions.length
              ? `${track.name} · Bar 2 · ${regions.map((region) => region.name).join(', ')}`
              : `Place a sample on ${track.name} at bar 2.`,
          ),
          h(
            'button',
            { type: 'button', disabled: regions.length === 0, onClick: () => store.undo() },
            'Undo',
          ),
        ]),
        browser.error.value && h('p', { role: 'alert' }, browser.error.value),
      ];
    };
  },
}).mount('#samples');
