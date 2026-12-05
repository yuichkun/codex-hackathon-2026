// Exercise recorded takes through the project store and playback compiler. Written grid
// positions, sounding times and one-step undo should agree with the keyboard performance.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import type { Transaction } from '../core/ops.ts';
import { PPQ, type Project } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { compilePlan } from '../engine/plan.ts';
import type { EngineEvent } from '../engine/protocol.ts';
import { createRecording } from './record.ts';

type MidiEvent = Extract<EngineEvent, { ev: 'midiIn' }>;

function midi(track: string, ticks: number | null, message: MidiEvent['message']): MidiEvent {
  return { ev: 'midiIn', track, ticks, message };
}

function commitTake(project: Project, tx: Transaction | null) {
  if (!tx) throw new Error('Expected a recorded take');
  const store = createStore(project);
  const result = store.commit(tx);
  if (!result.ok) throw new Error(result.error.message);
  expect(store.history).toMatchObject([{ label: 'Record', author: { kind: 'engine' } }]);
  return store;
}

describe('MIDI recording', () => {
  it('overdubs an existing region and preserves both the score and the played timing', () => {
    const project = structuredClone(demoProject);
    const region = project.tracks[0]!.regions[0]!;
    if (region.kind !== 'notes') throw new Error('Expected the demo phrase');
    region.start = PPQ;
    region.controllers = [{ at: 30, controller: 64, value: 0 }];

    const take = createRecording('t1', PPQ, () => project.loop);
    take.midi(midi('t1', PPQ + 221, { type: 'noteOn', pitch: 78, velocity: 111 }));
    take.midi(midi('t1', PPQ + 271, { type: 'controller', controller: 64, value: 107 }));
    take.midi(midi('t1', PPQ + 489, { type: 'noteOff', pitch: 78 }));
    const tx = take.finish(project, PPQ + 512);
    expect(tx?.ops).toContainEqual(expect.objectContaining({ op: 'addNotes', region: region.id }));
    const store = commitTake(project, tx);
    const phrase = store.project.tracks[0]!.regions[0]!;
    if (phrase.kind !== 'notes') throw new Error('Expected a note region');
    expect(phrase.notes).toHaveLength(region.notes.length + 1);
    expect(phrase.notes).toContainEqual(
      expect.objectContaining({
        pitch: 78,
        start: 240,
        length: 240,
        startOffset: -19,
        lengthOffset: 28,
        velocity: 111,
      }),
    );
    const track = compilePlan(store.project, { version: 1 }).tracks[0]!;
    expect(track.notes).toContainEqual({ pitch: 78, start: PPQ + 221, length: 268, velocity: 111 });
    expect(track.controllers).toEqual([
      { at: PPQ + 30, controller: 64, value: 0 },
      { at: PPQ + 271, controller: 64, value: 107 },
    ]);
    expect(store.undo()).toBe(true);
    expect(store.project.tracks).toEqual(project.tracks);
    expect(store.undo()).toBe(false);
  });

  it('extends a later overlapping region without moving its earlier performance', () => {
    const project = structuredClone(demoProject);
    const region = project.tracks[0]!.regions[0]!;
    if (region.kind !== 'notes') throw new Error('Expected the demo phrase');
    region.start = PPQ;
    region.controllers = [{ at: 42, controller: 64, value: 86 }];
    const before = compilePlan(project, { version: 1 }).tracks[0]!;
    const take = createRecording('t1', 0, () => project.loop);
    take.midi(midi('t1', 250, { type: 'noteOn', pitch: 81, velocity: 89 }));
    take.midi(midi('t1', 1050, { type: 'noteOff', pitch: 81 }));
    const store = commitTake(project, take.finish(project, 1200));
    const track = compilePlan(store.project, { version: 2 }).tracks[0]!;
    expect(store.project.tracks[0]!.regions).toHaveLength(1);
    expect(track.notes.filter(({ pitch }) => pitch !== 81)).toEqual(before.notes);
    expect(track.controllers).toEqual(before.controllers);
    expect(track.notes).toContainEqual({ start: 250, length: 800, pitch: 81, velocity: 89 });
  });

  it('creates a manual region beside a skill and closes a held note at stop', () => {
    const take = createRecording('t2', PPQ, () => demoProject.loop, PPQ / 3);
    take.midi(midi('t2', PPQ + 311, { type: 'noteOn', pitch: 47, velocity: 42 }));
    take.midi(midi('t2', PPQ + 333, { type: 'controller', controller: 64, value: 127 }));
    const store = commitTake(demoProject, take.finish(demoProject, PPQ + 344));
    const regions = store.project.tracks[1]!.regions;
    expect(regions).toContainEqual(demoProject.tracks[1]!.regions[0]);
    const region = regions.find((item) => item.source.kind === 'manual');
    if (region?.kind !== 'notes') throw new Error('Expected a manual note region');
    expect(region.notes).toHaveLength(1);
    const note = region.notes[0]!;
    expect(region.start + note.start).toBe(PPQ + 320);
    expect(note).toMatchObject({ length: 320, startOffset: -9, lengthOffset: -287 });
    const track = compilePlan(store.project, { version: 1 }).tracks[1]!;
    expect(track.notes).toEqual([{ pitch: 47, start: PPQ + 311, length: 33, velocity: 42 }]);
    expect(track.controllers).toEqual([{ at: PPQ + 333, controller: 64, value: 127 }]);
  });

  it('keeps a note when its release arrives after a newer transport timestamp', () => {
    const take = createRecording('t2', 0, () => demoProject.loop);
    take.midi(midi('t2', 101.6, { type: 'noteOn', pitch: 74, velocity: 82 }));
    take.position(200.3);
    take.midi(midi('t2', 190.4, { type: 'noteOff', pitch: 74 }));
    const store = commitTake(demoProject, take.finish(demoProject, 220.7));
    const track = compilePlan(store.project, { version: 1 }).tracks[1]!;
    expect(track.notes).toEqual([{ start: 102, length: 88, pitch: 74, velocity: 82 }]);
  });

  it('drops finished notes, held keys and pedal events when the loop wraps', () => {
    const loop = { enabled: true, start: PPQ, length: PPQ };
    const project = { ...demoProject, loop };
    const take = createRecording('t2', PPQ, () => loop);
    take.midi(midi('t2', 1000, { type: 'noteOn', pitch: 60, velocity: 85 }));
    take.midi(midi('t2', 1100, { type: 'noteOff', pitch: 60 }));
    take.midi(midi('t2', 1150, { type: 'controller', controller: 64, value: 127 }));
    take.midi(midi('t2', 1300, { type: 'noteOn', pitch: 62, velocity: 90 }));
    take.position(1900);
    take.position(975);
    take.midi(midi('t2', 995, { type: 'noteOff', pitch: 62 }));
    take.midi(midi('t2', 1020, { type: 'noteOn', pitch: 67, velocity: 72 }));
    take.midi(midi('t2', 1040, { type: 'controller', controller: 64, value: 0 }));
    const store = commitTake(project, take.finish(project, 1170));
    const track = compilePlan(store.project, { version: 1 }).tracks[1]!;
    expect(track.notes).toEqual([{ start: 1020, length: 150, pitch: 67, velocity: 72 }]);
    expect(track.controllers).toEqual([{ at: 1040, controller: 64, value: 0 }]);
  });

  it('makes no edit for a silent final lap, stopped input or another track', () => {
    const loop = { enabled: true, start: 0, length: PPQ };
    const take = createRecording('t1', 0, () => loop);
    take.midi(midi('t1', 150, { type: 'noteOn', pitch: 60, velocity: 96 }));
    take.position(940);
    take.position(4);
    take.midi(midi('t1', null, { type: 'noteOn', pitch: 66, velocity: 110 }));
    take.midi(midi('t2', 40, { type: 'noteOn', pitch: 75, velocity: 45 }));
    expect(take.finish(demoProject, 100)).toBeNull();
  });
});
