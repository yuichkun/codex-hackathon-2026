// The plan is the engine's view of the piece: verify sounding times and the data it receives.
import { describe, expect, it } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import {
  emptyProject,
  PPQ,
  type AudioRegion,
  type Note,
  type NoteRegion,
  type PluginSlot,
  type Track,
} from '../core/schema.ts';
import { compilePlan } from './plan.ts';

function note(id: string, start: number, overrides: Partial<Note> = {}): Note {
  return {
    id,
    start,
    pitch: 60,
    length: 10,
    velocity: 75,
    startOffset: 0,
    lengthOffset: 0,
    ...overrides,
  };
}

function region(id: string, start: number, notes: Note[]): NoteRegion {
  return {
    kind: 'notes',
    id,
    start,
    length: 100,
    mute: false,
    source: { kind: 'manual' },
    notes,
    controllers: [],
  };
}

const track: Track = {
  id: 't1',
  name: 'Keys',
  instrument: null,
  effects: [],
  volumeDb: 0,
  pan: 0,
  mute: false,
  solo: false,
  regions: [],
  lines: [],
};

describe('compilePlan', () => {
  it('uses sounding offsets and clips at the piece start and the region end', () => {
    const phrase = region('r1', 20, [
      note('n1', 2, { startOffset: -30 }),
      note('n2', 0, { startOffset: -5, lengthOffset: -20 }),
      note('n3', 92, { startOffset: 2, lengthOffset: 15 }),
      note('n4', 100, { startOffset: -20 }),
      note('n5', 99, { startOffset: 1 }),
      note('n6', 30, { lengthOffset: 8 }),
    ]);
    const project = { ...emptyProject(), tracks: [{ ...track, regions: [phrase] }] };
    expect(compilePlan(project, { version: 1 }).tracks[0]?.notes).toEqual([
      { start: 0, length: 10, pitch: 60, velocity: 75 },
      { start: 15, length: 1, pitch: 60, velocity: 75 },
      { start: 50, length: 18, pitch: 60, velocity: 75 },
      { start: 114, length: 6, pitch: 60, velocity: 75 },
    ]);
  });

  it('plays only controllers within the region when opening an older project', () => {
    const phrase = region('r1', 20, []);
    phrase.controllers = [-1, 0, 99, 100, 300].map((at) => ({ at, controller: 64, value: 127 }));
    const project = { ...emptyProject(), tracks: [{ ...track, regions: [phrase] }] };

    expect(compilePlan(project, { version: 1 }).tracks[0]?.controllers).toEqual([
      { at: 20, controller: 64, value: 127 },
      { at: 119, controller: 64, value: 127 },
    ]);
  });

  it('sorts notes and controllers across regions while preserving track mute and solo', () => {
    const late = region('r1', 20, [note('n1', 10, { pitch: 50 }), note('n2', 0)]);
    late.controllers = [{ at: 12, controller: 64, value: 0 }];
    const early = region('r2', 10, [note('n3', 10, { pitch: 48 })]);
    early.controllers = [{ at: 2, controller: 64, value: 127 }];
    const muted = { ...late, id: 'r3', mute: true };
    const project = {
      ...emptyProject(),
      tracks: [{ ...track, mute: true, solo: true, regions: [late, early, muted] }],
    };
    const original = structuredClone(project);
    expect(compilePlan(project, { version: 1 }).tracks[0]).toMatchObject({
      mute: true,
      solo: true,
      notes: [
        { start: 20, pitch: 48 },
        { start: 20, pitch: 60 },
        { start: 30, pitch: 50 },
      ],
      controllers: [
        { at: 12, controller: 64, value: 127 },
        { at: 32, controller: 64, value: 0 },
      ],
    });
    expect(project).toEqual(original);
  });

  it('maps audible clips, plugin slots, mixer settings and automation to wire data', () => {
    const clip: AudioRegion = {
      id: 'r1',
      kind: 'audio',
      start: 20,
      length: 120,
      mute: false,
      source: { kind: 'manual' },
      audio: { file: 'audio/rain.wav', durationSec: 4 },
      offsetSec: 0.25,
      gainDb: -4,
    };
    const instrument: PluginSlot = {
      id: 's1',
      plugin: { format: 'VST3', uid: 'synth', name: 'Synth' },
      state: 'c3RhdGU=',
      params: { cutoff: 0.6 },
      bypass: false,
    };
    const effect: PluginSlot = {
      id: 's2',
      plugin: { format: 'AU', uid: 'delay', name: 'Delay' },
      params: {},
      bypass: true,
    };
    const lines: Track['lines'] = [
      {
        target: { kind: 'param', slot: 's1', param: 'cutoff' },
        points: [
          { at: 10, value: 0.2, shape: 'step' },
          { at: 40, value: 0.6, shape: 'linear' },
        ],
      },
    ];
    const project = {
      ...emptyProject(),
      tracks: [
        {
          ...track,
          volumeDb: -3,
          pan: 0.5,
          instrument,
          effects: [effect],
          lines,
          regions: [clip, { ...clip, id: 'r2', mute: true }],
        },
      ],
    };
    const plan = compilePlan(project, { version: 2, audioPath: (file) => `/music/${file}` });
    expect(plan.tracks[0]).toEqual({
      id: 't1',
      mute: false,
      solo: false,
      volumeDb: -3,
      pan: 0.5,
      notes: [],
      controllers: [],
      lines,
      instrument: {
        slot: 's1',
        format: 'VST3',
        uid: 'synth',
        state: 'c3RhdGU=',
        params: { cutoff: 0.6 },
        bypass: false,
      },
      effects: [{ slot: 's2', format: 'AU', uid: 'delay', params: {}, bypass: true }],
      audio: [
        { file: '/music/audio/rain.wav', start: 20, length: 120, offsetSec: 0.25, gainDb: -4 },
      ],
    });
    expect(compilePlan(project, { version: 3 }).tracks[0]?.audio[0]?.file).toBe('audio/rain.wav');
  });

  it('compiles the demo deterministically without changing the project', () => {
    const project = structuredClone(demoProject);
    const plan = compilePlan(project, { version: 4 });
    expect(plan).toMatchObject({
      version: 4,
      ppq: PPQ,
      tempoBpm: project.tempoBpm,
      meter: project.meter,
      loop: project.loop,
      tracks: [
        { id: 't1', instrument: null },
        { id: 't2', instrument: null, notes: [] },
      ],
    });
    expect(plan.tracks[0]?.notes).toHaveLength(12);
    expect(plan.tracks[0]?.notes[1]).toEqual({
      start: PPQ + 14,
      length: PPQ - 60,
      pitch: 64,
      velocity: 70,
    });
    expect(compilePlan(project, { version: 5 })).toEqual({ ...plan, version: 5 });
    expect(project).toEqual(demoProject);
  });
});
