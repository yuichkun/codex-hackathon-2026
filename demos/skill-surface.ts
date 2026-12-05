// Run the library sample in the skill worker and the isolated surface. Keep the
// demo's values, preview sound and event log in the host page.
import { createApp, h, onBeforeUnmount, shallowRef } from 'vue';
import '../src/app/tokens.css';
import SkillSurface from '../src/app/views/SkillSurface.vue';
import { demoProject } from '../src/core/fixtures.ts';
import type { ControlValue } from '../src/core/schema.ts';
import { ticksToSeconds } from '../src/core/time.ts';
import { buildSkillInput } from '../src/skills/input.ts';
import type { SkillOutput } from '../src/skills/kit.ts';
import { createSkillRuntime } from '../src/skills/runtime.ts';
import kitSource from '../src/skills/kit.ts?raw';
import sampleSource from '../library/skills/xy-candidates/skill.ts?raw';

const name = 'xy-candidates';
type Values = Record<string, ControlValue>;

// Vite embeds the two sources in both dev and built demos. Compile them here
// because this standalone page has no Electron host to provide a built skill.
async function buildSample(): Promise<string> {
  const ts = await import('typescript');
  function compile(source: string) {
    return ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        removeComments: true,
      },
    }).outputText;
  }
  return `
    const kit = {};
    ((exports) => { ${compile(kitSource)} })(kit);
    const sample = {};
    ((exports, require) => { ${compile(sampleSource)} })(sample, (id) => {
      if (id !== 'kit') throw new Error('The sample imports an unknown module: ' + id);
      return kit;
    });
    export default sample.default;
  `;
}

async function start() {
  const code = await buildSample();
  const runtime = createSkillRuntime();
  await runtime.setSkill({ name, code, builtAt: Date.now() });
  const skill = await runtime.describe(name);
  const project = structuredClone(demoProject);
  const region = project.tracks
    .flatMap((track) => track.regions)
    .find((r) => r.source.kind === 'skill');
  if (!region || region.source.kind !== 'skill') throw new Error('A skill region is required.');
  region.source = { ...region.source, skill: name, curves: {}, values: {} };
  const input = buildSkillInput(project, region.id, skill.controls);
  const duration = ticksToSeconds(input.range.length, project.tempoBpm);

  createApp({
    setup() {
      const values = shallowRef<Values>(input.values);
      const events = shallowRef<string[]>([]);
      const status = shallowRef('Sound off');
      let audio: AudioContext | undefined;
      let loop: AudioBufferSourceNode | undefined;
      let audition: SkillOutput | null = null;
      let revision = 0;

      function record(line: string) {
        events.value = [line, ...events.value.slice(0, 19)];
      }

      function preview(patch: Values) {
        return runtime.run(name, { ...input, values: { ...values.value, ...patch } });
      }

      function onValues(patch: Values, { live }: { live: boolean }) {
        values.value = { ...values.value, ...patch };
        record(`values(${JSON.stringify(patch)}, { live: ${live} })`);
      }

      async function play(output: SkillOutput | null) {
        const version = ++revision;
        loop?.stop();
        loop?.disconnect();
        loop = undefined;
        if (!audio || audio.state !== 'running' || !output) return;

        // Render one region once, then loop it at the audio clock's exact boundary.
        const sampleRate = 24000;
        const render = new OfflineAudioContext(1, Math.ceil(duration * sampleRate), sampleRate);
        for (const note of output.notes) {
          const at = Math.max(
            0,
            ticksToSeconds(note.start + (note.startOffset ?? 0), project.tempoBpm),
          );
          const length = ticksToSeconds(note.length + (note.lengthOffset ?? 0), project.tempoBpm);
          const end = Math.min(duration, at + length);
          if (!(end > at)) continue;
          const tone = render.createOscillator();
          const gain = render.createGain();
          tone.type = 'triangle';
          tone.frequency.value = 440 * 2 ** ((note.pitch - 69) / 12);
          gain.gain.setValueAtTime(0, at);
          gain.gain.linearRampToValueAtTime(
            (0.16 * (note.velocity ?? 80)) / 127,
            Math.min(at + 0.008, (at + end) / 2),
          );
          gain.gain.linearRampToValueAtTime(0, end);
          tone.connect(gain).connect(render.destination);
          tone.start(at);
          tone.stop(end);
        }
        const buffer = await render.startRendering();
        if (revision !== version) return;
        loop = audio.createBufferSource();
        loop.buffer = buffer;
        loop.loop = true;
        loop.connect(audio.destination);
        loop.start();
      }

      function onAudition(output: SkillOutput | null) {
        audition = output;
        record(output ? `audition(${output.notes.length} notes)` : 'audition(null)');
        void play(output).catch((error: Error) => record(error.message));
      }

      async function enableSound() {
        try {
          audio ??= new AudioContext();
          await audio.resume();
          status.value = 'Sound on';
          await play(audition);
        } catch (error) {
          record(error instanceof Error ? error.message : String(error));
        }
      }

      onBeforeUnmount(() => {
        void play(null);
        void audio?.close();
        void runtime.setSkill({ name, builtAt: Date.now() });
      });

      return () =>
        h('main', [
          h('header', [
            h('div', [
              h('h1', 'Candidate audition'),
              h(
                'p',
                `${input.context.track.name} · ${input.range.length / input.context.barTicks} bars · ${project.tempoBpm} BPM`,
              ),
            ]),
            h(
              'button',
              {
                type: 'button',
                disabled: status.value === 'Sound on',
                onClick: enableSound,
              },
              status.value === 'Sound on' ? status.value : 'Enable sound',
            ),
          ]),
          h(SkillSurface, {
            code,
            context: input.context,
            values: values.value,
            preview,
            onValues,
            onAudition,
          }),
          h('section', { 'aria-labelledby': 'events-heading' }, [
            h('h2', { id: 'events-heading' }, 'Surface events'),
            h(
              'pre',
              events.value.join('\n') || 'Move the pad or audition a candidate to see its event.',
            ),
          ]),
        ]);
    },
  }).mount('#app');
}

void start().catch((error: Error) => {
  const root = document.querySelector('#app');
  if (root) root.textContent = `Could not load the sample: ${error.message}`;
});
