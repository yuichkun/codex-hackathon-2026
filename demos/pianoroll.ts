// An isolated host for PianoRollView, with editable fixture data and a small audition synth.
// Only the four operations the view emits are needed by this demo.
import { computed, createApp, h, onBeforeUnmount, shallowRef } from 'vue';
import '../src/app/tokens.css';
import PianoRollView from '../src/app/views/PianoRollView.vue';
import { demoProject } from '../src/core/fixtures.ts';
import type { Transaction } from '../src/core/ops.ts';
import { emptySession, type NoteRegion, type Session } from '../src/core/schema.ts';

createApp({
  setup() {
    const project = shallowRef(structuredClone(demoProject));
    const session = shallowRef<Session>({ ...emptySession(), focusedRegion: 'r1' });
    const regions = computed(() =>
      project.value.tracks.flatMap((track) =>
        track.regions.filter((region): region is NoteRegion => region.kind === 'notes'),
      ),
    );
    const region = computed(() =>
      regions.value.find((item) => item.id === session.value.focusedRegion)!,
    );
    const feedback = shallowRef('');
    let context: AudioContext | undefined;
    const voices = new Map<number, OscillatorNode>();

    // Work on a copy so a rejected batch never partially updates the fixture.
    function transaction(tx: Transaction) {
      const next = structuredClone(project.value);
      const target = next.tracks
        .flatMap((track) => track.regions)
        .find((item) => item.id === region.value.id);
      if (target?.kind !== 'notes') return;
      for (const op of tx.ops) {
        if (!('region' in op) || op.region !== target.id) return;
        if (op.op === 'detachSkill' && target.source.kind === 'skill') {
          target.source = { kind: 'manual', origin: target.source };
        } else if (target.source.kind === 'manual' && op.op === 'addNotes') {
          for (const note of op.notes) {
            const number = next.nextId.n ?? 1;
            next.nextId.n = number + 1;
            target.notes.push({
              velocity: 80,
              startOffset: 0,
              lengthOffset: 0,
              ...note,
              id: `n${number}`,
            });
          }
        } else if (target.source.kind === 'manual' && op.op === 'removeNotes') {
          target.notes = target.notes.filter((note) => !op.notes.includes(note.id));
        } else if (target.source.kind === 'manual' && op.op === 'setNotes') {
          for (const { id, spelling, ...fields } of op.notes) {
            const note = target.notes.find((item) => item.id === id);
            if (!note) return;
            Object.assign(note, fields);
            if (spelling === null) delete note.spelling;
            else if (spelling !== undefined) note.spelling = spelling;
          }
        } else return;
      }
      project.value = next;
    }

    function stopVoice(pitch: number) {
      voices.get(pitch)?.stop();
      voices.delete(pitch);
    }

    function silence() {
      for (const pitch of voices.keys()) stopVoice(pitch);
    }

    function audition({ pitch, velocity, on }: { pitch: number; velocity: number; on: boolean }) {
      stopVoice(pitch);
      if (!on) return;
      try {
        context ??= new AudioContext();
        if (context.state === 'suspended') {
          void context.resume().catch(() => {
            feedback.value = 'Audio preview is unavailable.';
          });
        }
        const voice = context.createOscillator();
        const level = context.createGain();
        voice.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
        level.gain.value = (0.14 * velocity) / 127;
        voice.connect(level).connect(context.destination);
        voice.onended = () => {
          voice.disconnect();
          level.disconnect();
        };
        voice.start();
        voices.set(pitch, voice);
      } catch {
        feedback.value = 'Audio preview is unavailable.';
      }
    }

    window.addEventListener('blur', silence);
    onBeforeUnmount(() => {
      window.removeEventListener('blur', silence);
      silence();
      void context?.close();
    });

    function selectRegion(event: Event) {
      const focusedRegion = (event.currentTarget as HTMLSelectElement).value;
      const track = project.value.tracks.find((item) =>
        item.regions.some((part) => part.id === focusedRegion),
      );
      silence();
      session.value = {
        ...session.value,
        focusedRegion,
        selection: {
          tracks: track ? [track.id] : [],
          regions: [focusedRegion],
          notes: [],
          range: null,
        },
      };
    }

    return () =>
      h('main', { class: 'demo-shell' }, [
        h('header', { class: 'demo-header' }, [
          h('h1', 'Demo project'),
          h('label', [
            'Region',
            h(
              'select',
              { value: region.value.id, onChange: selectRegion },
              regions.value.map((item) => h('option', { value: item.id }, item.name ?? item.id)),
            ),
          ]),
        ]),
        h(PianoRollView, {
          key: region.value.id,
          project: project.value,
          region: region.value,
          session: session.value,
          onTransaction: transaction,
          onSession: (patch: Partial<Session>) => {
            session.value = { ...session.value, ...patch };
          },
          onAudition: audition,
        }),
        feedback.value && h('p', { role: 'status' }, feedback.value),
      ]);
  },
}).mount('#app');
