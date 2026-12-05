// Exercise the operation contract against the shared demo, including cross-operation references
// and failures after earlier operations have already allocated ids or changed nested content.
import { describe, expect, it } from 'vite-plus/test';
import { apply } from './apply.ts';
import { demoProject } from './fixtures.ts';
import type { Author, Op } from './ops.ts';
import { PPQ, type PluginRef, type Project } from './schema.ts';

function freezeDeep(value: unknown): void {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    Object.values(value).forEach(freezeDeep);
  }
}

const demo = structuredClone(demoProject);
freezeDeep(demo);

const human: Author = { kind: 'human' };
const runtime: Author = { kind: 'skill', region: 'r2' };
const plugin: PluginRef = { format: 'AU', uid: 'organ', name: 'Organ' };
const audio = { file: 'audio/phrase.wav', durationSec: 1.2 };
const note = { pitch: 60, start: 0, length: PPQ };
const pedal = { at: 12, controller: 64, value: 127 };

function accepted(project: Project, ops: Op[], author: Author = human) {
  const result = apply(project, { ops, author });
  if (!result.ok) throw new Error(`Op ${result.error.index}: ${result.error.message}`);
  return result;
}

function noteRegion(project: Project, id: string) {
  const region = project.tracks.flatMap((track) => track.regions).find((item) => item.id === id);
  if (region?.kind !== 'notes') throw new Error(`Expected note region ${id}`);
  return region;
}

describe('apply', () => {
  it('updates project fields and orders mixer tracks while preserving a deeply frozen input', () => {
    const { project, created } = accepted(demo, [
      {
        op: 'setProject',
        name: 'Waltz',
        tempoBpm: 140,
        meter: { numerator: 3, denominator: 4 },
        bars: 3,
        loop: { enabled: false, length: PPQ },
      },
      { op: 'addTrack', name: 'Strings', index: 1 },
      {
        op: 'setTrack',
        track: 't2',
        index: 0,
        name: 'Kick',
        volumeDb: -12,
        pan: 1,
        mute: true,
        solo: true,
      },
    ]);
    expect(project).toMatchObject({
      name: 'Waltz',
      tempoBpm: 140,
      meter: { numerator: 3, denominator: 4 },
      bars: 3,
      loop: { enabled: false, start: 0, length: PPQ },
    });
    expect(created).toEqual([null, 't3', null]);
    expect(project.tracks.map((track) => track.id)).toEqual(['t2', 't1', 't3']);
    expect(project.tracks[0]).toMatchObject({
      name: 'Kick',
      volumeDb: -12,
      pan: 1,
      mute: true,
      solo: true,
    });
    expect(project.tracks[2]).toMatchObject({
      name: 'Strings',
      volumeDb: 0,
      pan: 0,
      solo: false,
      mute: false,
      instrument: null,
      effects: [],
      lines: [],
      regions: [],
    });
    const removed = accepted(project, [{ op: 'removeTrack', track: 't3' }, { op: 'addTrack' }]);
    expect(removed.created).toEqual([null, 't4']);
    expect(removed.project.tracks.map((track) => track.id)).toEqual(['t2', 't1', 't4']);
    expect(demo).toEqual(demoProject);
  });

  it('changes plugin slots and removes only the automation for a discarded slot', () => {
    const effect = { kind: 'param', slot: 's2', param: 'gain' } as const;
    const instrument = { kind: 'param', slot: 's1', param: 'gain' } as const;
    const points = [
      { at: PPQ, value: 1 },
      { at: 0, value: 0 },
    ];
    const { project, created } = accepted(demo, [
      { op: 'setInstrument', track: 't1', plugin },
      { op: 'addEffect', track: 't1', plugin },
      { op: 'addEffect', track: 't1', plugin, index: 0 },
      { op: 'setPlugin', track: 't1', slot: 's2', params: { gain: 1, wet: 0 }, state: 'AA==' },
      {
        op: 'setPlugin',
        track: 't1',
        slot: 's2',
        params: { gain: 0.5 },
        bypass: true,
        state: 'AQ==',
      },
      { op: 'setLine', track: 't1', target: effect, points },
      { op: 'setLine', track: 't1', target: instrument, points },
    ]);
    expect(created).toEqual(['s1', 's2', 's3', null, null, null, null]);
    const track = project.tracks[0]!;
    expect(track.effects.map((slot) => slot.id)).toEqual(['s3', 's2']);
    expect(track.effects[1]).toMatchObject({
      plugin,
      bypass: true,
      params: { gain: 0.5, wet: 0 },
      state: 'AQ==',
    });
    expect(
      track.lines.find((line) => line.target.kind === 'param' && line.target.slot === 's2')?.points,
    ).toEqual([points[1], points[0]]);
    const withoutEffect = accepted(project, [
      { op: 'removeEffect', track: 't1', slot: 's2' },
    ]).project;
    expect(withoutEffect.tracks[0]!.effects.map((slot) => slot.id)).toEqual(['s3']);
    expect(withoutEffect.tracks[0]!.lines.map((line) => line.target)).toEqual(
      expect.arrayContaining([instrument, { kind: 'volume' }]),
    );
    expect(withoutEffect.tracks[0]!.lines).toHaveLength(2);
    for (const replacement of [plugin, null]) {
      const updated = accepted(withoutEffect, [
        { op: 'setInstrument', track: 't1', plugin: replacement },
      ]);
      expect(updated.created).toEqual([replacement ? 's4' : null]);
      expect(updated.project.tracks[0]!.instrument?.id ?? null).toBe(replacement ? 's4' : null);
      expect(updated.project.tracks[0]!.lines).toEqual(demo.tracks[0]!.lines);
    }
  });

  it('overwrites each automation target independently and deletes a line with empty points', () => {
    const a = { kind: 'controller', controller: 1 } as const;
    const b = { kind: 'controller', controller: 64 } as const;
    const points = [
      { at: 0, value: 0 },
      { at: PPQ, value: 127 },
    ];
    const { project } = accepted(demo, [
      { op: 'setLine', track: 't2', target: a, points },
      { op: 'setLine', track: 't2', target: b, points },
      {
        op: 'setLine',
        track: 't2',
        target: a,
        points: [{ at: PPQ * 2, value: 64, shape: 'step' }],
      },
      { op: 'setLine', track: 't2', target: b, points: [] },
    ]);
    expect(project.tracks[1]!.lines).toEqual([
      { target: a, points: [{ at: PPQ * 2, value: 64, shape: 'step' }] },
    ]);
  });

  it('creates note and audio regions, derives audio duration, and moves regions across tracks', () => {
    const { project, created } = accepted(demo, [
      { op: 'addNoteRegion', track: 't1', start: PPQ, length: PPQ, name: 'Lead', notes: [note] },
      { op: 'addAudioRegion', track: 't1', start: PPQ * 2, audio },
      {
        op: 'setRegion',
        region: 'r4',
        track: 't2',
        name: 'Sound',
        start: 0,
        length: PPQ,
        mute: true,
        gainDb: -6,
        offsetSec: 0.1,
      },
    ]);
    expect(created).toEqual(['r3', 'r4', null]);
    expect(noteRegion(project, 'r3')).toMatchObject({
      name: 'Lead',
      source: { kind: 'manual' },
      start: PPQ,
      length: PPQ,
      mute: false,
      controllers: [],
      notes: [{ ...note, id: 'n13', velocity: 80, startOffset: 0, lengthOffset: 0 }],
    });
    expect(project.tracks[0]!.regions.some((region) => region.id === 'r4')).toBe(false);
    expect(project.tracks[1]!.regions.find((region) => region.id === 'r4')).toMatchObject({
      kind: 'audio',
      name: 'Sound',
      audio,
      start: 0,
      length: PPQ,
      mute: true,
      gainDb: -6,
      offsetSec: 0.1,
    });
    const fresh = accepted(project, [
      { op: 'removeRegion', region: 'r4' },
      { op: 'addAudioRegion', track: 't2', start: 0, audio },
    ]);
    expect(fresh.created).toEqual([null, 'r5']);
    expect(fresh.project.tracks[1]!.regions.find((region) => region.id === 'r5')).toMatchObject({
      length: PPQ * 2,
      offsetSec: 0,
      gainDb: 0,
    });
  });

  it('distinguishes written from played time and allocates fresh note ids for replacements', () => {
    const edited = accepted(demo, [
      { op: 'addNotes', region: 'r1', notes: [{ ...note, spelling: 'B#3' }] },
      { op: 'setControllers', region: 'r1', controllers: [pedal] },
      {
        op: 'setNotes',
        region: 'r1',
        notes: [{ id: 'n13', startOffset: -10, lengthOffset: 5, velocity: 127, spelling: null }],
      },
      { op: 'removeNotes', region: 'r1', notes: ['n1', 'n2'] },
    ]);
    expect(edited.created).toEqual([null, null, null, null]);
    const region = noteRegion(edited.project, 'r1');
    expect(region.controllers).toEqual([pedal]);
    expect(region.notes.find((item) => item.id === 'n13')).toEqual({
      id: 'n13',
      ...note,
      velocity: 127,
      startOffset: -10,
      lengthOffset: 5,
    });
    expect(region.notes.map((item) => item.id)).not.toContain('n1');
    expect(region.notes.map((item) => item.id)).not.toContain('n2');
    const replaced = accepted(edited.project, [
      { op: 'replaceNotes', region: 'r1', notes: [note], controllers: [] },
    ]);
    expect(noteRegion(replaced.project, 'r1')).toMatchObject({
      controllers: [],
      notes: [{ id: 'n14', ...note }],
    });
    expect(replaced.project.nextId.n).toBe(15);
  });

  it('records only the explicit controls a person sets when placing a skill', () => {
    const place = {
      op: 'placeSkill',
      track: 't1',
      start: 0,
      length: PPQ,
      skill: 'bounce',
    } as const;
    const values = { density: 0, swing: false };
    const humanPlacement = accepted(demo, [{ ...place, values }, place]);
    const aiPlacement = accepted(demo, [{ ...place, values }], { kind: 'ai', agent: 'codex' });
    expect(noteRegion(humanPlacement.project, 'r3').source).toMatchObject({
      values,
      touched: ['density', 'swing'],
    });
    expect(noteRegion(humanPlacement.project, 'r4').source).toMatchObject({
      values: {},
      touched: [],
    });
    expect(noteRegion(aiPlacement.project, 'r3').source).toMatchObject({ values, touched: [] });
  });

  it.each(['audio/phrase.wav', 'phrase.wav', './audio/takes/../phrase.wav'])(
    'preserves the project-relative audio reference %s',
    (file) => {
      const { project } = accepted(demo, [
        { op: 'addAudioRegion', track: 't1', start: 0, audio: { ...audio, file } },
      ]);
      expect(project.tracks[0]!.regions.at(-1)).toMatchObject({ kind: 'audio', audio: { file } });
    },
  );

  it.each([
    '/Music/phrase.wav',
    'C:\\Music\\phrase.wav',
    '\\\\studio\\phrase.wav',
    '../phrase.wav',
    'file:///Music/phrase.wav',
    '',
    'audio/',
  ])('rejects audio references that do not name a file in the project (%j)', (file) => {
    expect(
      apply(demo, {
        author: human,
        ops: [{ op: 'addAudioRegion', track: 't1', start: 0, audio: { ...audio, file } }],
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'invalid', index: 0, message: expect.stringContaining('relative path') },
    });
  });

  it('remembers only the controls changed by a human and restores a detached skill source', () => {
    const placed = accepted(demo, [
      {
        op: 'placeSkill',
        track: 't1',
        start: PPQ,
        length: PPQ,
        name: 'Bounce',
        skill: 'bounce',
        material: ['r1'],
        values: { density: 2 },
        seed: 7,
      },
    ]);
    expect(placed.created).toEqual(['r3']);
    expect(noteRegion(placed.project, 'r3')).toMatchObject({
      name: 'Bounce',
      notes: [],
      controllers: [],
      source: { kind: 'skill', skill: 'bounce', material: ['r1'], values: { density: 2 }, seed: 7 },
    });
    const shape = [
      { at: 0, value: 2 },
      { at: 1, value: 4 },
    ];
    const ai = accepted(
      placed.project,
      [
        {
          op: 'setSkill',
          region: 'r2',
          values: { swing: 1 },
          curves: { pitch: shape },
          material: ['r3'],
          seed: 42,
        },
      ],
      { kind: 'ai', agent: 'codex' },
    );
    const { project } = accepted(ai.project, [
      {
        op: 'setSkill',
        region: 'r2',
        values: { pitch: 60, density: 6 },
        curves: { density: null },
      },
      { op: 'setSkill', region: 'r2', values: { pitch: 61 } },
    ]);
    const source = noteRegion(project, 'r2').source;
    expect(source).toMatchObject({
      kind: 'skill',
      values: { swing: 1, density: 6, pitch: 61 },
      touched: expect.arrayContaining(['density', 'pitch']),
      curves: { pitch: shape },
      material: ['r3'],
      seed: 42,
    });
    if (source.kind !== 'skill') throw new Error('Expected a skill source');
    expect(source.touched).toHaveLength(2);
    expect(source.curves).toEqual({ pitch: shape });
    const detached = accepted(project, [
      { op: 'detachSkill', region: 'r2' },
      { op: 'addNotes', region: 'r2', notes: [note] },
    ]);
    expect(noteRegion(detached.project, 'r2').source).toEqual({ kind: 'manual', origin: source });
    const relinked = accepted(detached.project, [{ op: 'relinkSkill', region: 'r2' }]);
    expect(noteRegion(relinked.project, 'r2').source).toEqual(source);
  });

  it('removes missing material references from both live and detached skill sources', () => {
    const { project } = accepted(demo, [
      { op: 'setSkill', region: 'r2', material: ['r1'] },
      {
        op: 'placeSkill',
        track: 't2',
        start: 0,
        length: PPQ,
        skill: 'echo',
        material: ['r1', 'r2'],
      },
      { op: 'detachSkill', region: 'r3' },
      { op: 'removeRegion', region: 'r1' },
      { op: 'relinkSkill', region: 'r3' },
    ]);
    expect(noteRegion(project, 'r2').source).toMatchObject({ material: [] });
    expect(noteRegion(project, 'r3').source).toMatchObject({ material: ['r2'] });
    const cascaded = accepted(demo, [
      { op: 'setSkill', region: 'r2', material: ['r1'] },
      { op: 'removeTrack', track: 't1' },
    ]);
    expect(noteRegion(cascaded.project, 'r2').source).toMatchObject({ material: [] });
  });

  const noteOps = [
    { op: 'addNotes', region: 'r2', notes: [note] },
    { op: 'setNotes', region: 'r2', notes: [{ id: 'n13', pitch: 48 }] },
    { op: 'removeNotes', region: 'r2', notes: ['n13'] },
    { op: 'replaceNotes', region: 'r2', notes: [{ ...note, pitch: 55 }], controllers: [pedal] },
    { op: 'setControllers', region: 'r2', controllers: [] },
  ] satisfies Op[];
  it('allows the owning skill to write its notes and controllers', () => {
    const changed = accepted(demo, noteOps, runtime);
    expect(noteRegion(changed.project, 'r2')).toMatchObject({
      notes: [{ ...note, id: 'n14', pitch: 55 }],
      controllers: [],
    });
  });

  it('rejects missing elements in notes and controllers returned by a skill', () => {
    const notes = [note];
    const controllers = [pedal];
    notes.length = 2;
    controllers.length = 2;
    const ops: Op[] = [
      { op: 'replaceNotes', region: 'r2', notes },
      { op: 'setControllers', region: 'r2', controllers },
    ];
    for (const op of ops) {
      expect(apply(demo, { ops: [op], author: runtime })).toMatchObject({
        ok: false,
        error: { index: 0, code: 'invalid' },
      });
    }
  });

  it('preserves signed performance offsets even when playback must clamp duration', () => {
    const lengthOffset = -note.length - 1;
    const { project } = accepted(demo, [
      { op: 'setNotes', region: 'r1', notes: [{ id: 'n1', lengthOffset }] },
    ]);
    expect(noteRegion(project, 'r1').notes.find((item) => item.id === 'n1')).toMatchObject({
      ...note,
      lengthOffset,
    });
  });

  it('protects written notes on resize while a shorter skill region awaits generation', () => {
    const shrink = { op: 'setRegion', length: PPQ } as const;
    expect(apply(demo, { author: human, ops: [{ ...shrink, region: 'r1' }] })).toMatchObject({
      ok: false,
      error: { index: 0, code: 'invalid' },
    });
    const generated = accepted(
      demo,
      [{ op: 'replaceNotes', region: 'r2', notes: [note, { ...note, start: PPQ }] }],
      runtime,
    ).project;
    const resized = accepted(generated, [{ ...shrink, region: 'r2' }]).project;
    expect(noteRegion(resized, 'r2')).toMatchObject({
      length: PPQ,
      source: noteRegion(generated, 'r2').source,
      notes: [{ id: 'n13', ...note }],
    });
    expect(noteRegion(generated, 'r2').notes).toHaveLength(2);
  });

  it.each([
    { op: 'setControllers', region: 'r1', controllers: [], author: human },
    { op: 'replaceNotes', region: 'r2', notes: [note], controllers: [], author: runtime },
  ] satisfies (Op & { author: Author })[])(
    'accepts controllers only within the region when applying $op',
    ({ author, ...op }) => {
      const { length } = noteRegion(demo, op.region);
      const controllers = [0, length - 1].map((at) => ({ ...pedal, at }));
      const { project } = accepted(demo, [{ ...op, controllers }], author);
      expect(noteRegion(project, op.region).controllers).toEqual(controllers);

      for (const at of [length, length + 1]) {
        expect(
          apply(demo, {
            author,
            ops: [{ ...op, controllers: [controllers[0]!, { ...pedal, at }] }],
          }),
        ).toMatchObject({ ok: false, error: { index: 0, code: 'invalid' } });
      }
    },
  );

  it('refuses to shrink a manual region past a recorded controller', () => {
    const lastTick = { ...pedal, at: PPQ - 1 };
    const boundary = { ...pedal, at: PPQ };
    const recorded = accepted(demo, [
      { op: 'replaceNotes', region: 'r1', notes: [], controllers: [lastTick, boundary] },
    ]).project;
    const resize = { op: 'setRegion', region: 'r1', length: PPQ } as const;
    expect(apply(recorded, { author: human, ops: [resize] })).toMatchObject({
      ok: false,
      error: { index: 0, code: 'invalid' },
    });
    expect(noteRegion(recorded, 'r1').controllers).toEqual([lastTick, boundary]);

    const resized = accepted(recorded, [
      { op: 'setControllers', region: 'r1', controllers: [lastTick] },
      resize,
    ]).project;
    expect(noteRegion(resized, 'r1')).toMatchObject({ length: PPQ, controllers: [lastTick] });
  });

  it('drops derived controllers at or beyond the new end while awaiting regeneration', () => {
    const controllers = [PPQ - 1, PPQ, 3 * PPQ].map((at) => ({ at, controller: 1, value: 127 }));
    const generated = accepted(
      demo,
      [{ op: 'setControllers', region: 'r2', controllers }],
      runtime,
    ).project;
    const resized = accepted(generated, [{ op: 'setRegion', region: 'r2', length: PPQ }]).project;
    expect(noteRegion(resized, 'r2').controllers).toEqual([controllers[0]]);
    expect(noteRegion(generated, 'r2').controllers).toEqual(controllers);
  });

  it.each(noteOps)('restricts $op to the owning skill and to note regions', (op) => {
    const seeded = accepted(
      demo,
      [{ op: 'replaceNotes', region: 'r2', notes: [note] }],
      runtime,
    ).project;
    const authors: Author[] = [
      human,
      { kind: 'ai', agent: 'codex' },
      { kind: 'engine' },
      { kind: 'skill', region: 'r1' },
    ];
    for (const author of authors) {
      expect(apply(seeded, { ops: [op], author })).toMatchObject({
        ok: false,
        error: { index: 0, code: 'conflict', message: expect.stringMatching(/detach/i) },
      });
    }
    const asAudio = accepted(demo, [
      { op: 'addAudioRegion', track: 't1', start: 0, audio },
    ]).project;
    expect(
      apply(asAudio, { ops: [{ ...op, region: 'r3' }], author: { kind: 'skill', region: 'r3' } }),
    ).toMatchObject({ ok: false, error: { index: 0 } });
  });

  const invalid: Op[] = [
    { op: 'setProject', tempoBpm: 19 },
    { op: 'setProject', tempoBpm: 401 },
    { op: 'setProject', tempoBpm: NaN },
    { op: 'setProject', bars: 0 },
    { op: 'setProject', meter: { numerator: 33, denominator: 4 } },
    { op: 'setProject', loop: { start: -1 } },
    { op: 'setProject', loop: { length: 0 } },
    { op: 'setProject', loop: { length: 12.5 } },
    { op: 'addTrack', index: -1 },
    { op: 'setTrack', track: 't1', volumeDb: 13 },
    { op: 'setTrack', track: 't1', pan: -1.1 },
    { op: 'addEffect', track: 't1', plugin, index: -1 },
    { op: 'addNoteRegion', track: 't1', start: -1, length: 1 },
    { op: 'addAudioRegion', track: 't1', start: 0, length: 0, audio },
    { op: 'setRegion', region: 'r1', start: 0.5 },
    { op: 'setRegion', region: 'r1', length: 0 },
    { op: 'addNotes', region: 'r1', notes: [{ ...note, pitch: 128 }] },
    { op: 'addNotes', region: 'r1', notes: [{ ...note, velocity: 0 }] },
    { op: 'addNotes', region: 'r1', notes: [{ ...note, start: -1 }] },
    { op: 'addNotes', region: 'r1', notes: [{ ...note, startOffset: 0.3 }] },
    { op: 'setNotes', region: 'r1', notes: [{ id: 'n1', lengthOffset: -0.2 }] },
    { op: 'setNotes', region: 'r1', notes: [{ id: 'n1', length: 0 }] },
    { op: 'replaceNotes', region: 'r1', notes: [{ ...note, length: 1.5 }] },
    { op: 'setControllers', region: 'r1', controllers: [{ ...pedal, at: 0.5 }] },
    { op: 'setLine', track: 't1', target: { kind: 'volume' }, points: [{ at: 1.5, value: -5 }] },
    { op: 'placeSkill', track: 't1', start: -1, length: PPQ, skill: 'pulse' },
  ];
  it.each(invalid)('rejects invalid fields in %j', (op) => {
    expect(apply(demo, { author: human, ops: [op] })).toMatchObject({
      ok: false,
      error: { index: 0, code: 'invalid', message: expect.stringMatching(/[a-z]/i) },
    });
  });

  const missing: Op[] = [
    { op: 'removeTrack', track: 't9' },
    { op: 'setInstrument', track: 't9', plugin },
    { op: 'removeEffect', track: 't1', slot: 's9' },
    { op: 'setPlugin', track: 't1', slot: 's9', bypass: true },
    { op: 'removeRegion', region: 'r9' },
    { op: 'setRegion', region: 'r1', track: 't9' },
    { op: 'removeNotes', region: 'r1', notes: ['n2', 'n99'] },
    { op: 'setNotes', region: 'r1', notes: [{ id: 'n99', pitch: 20 }] },
    {
      op: 'setLine',
      track: 't1',
      target: { kind: 'param', slot: 's9', param: 'mix' },
      points: [{ at: 0, value: 0.5 }],
    },
    { op: 'placeSkill', track: 't2', skill: 'pulse', start: 0, length: PPQ, material: ['r9'] },
    { op: 'setSkill', region: 'r2', material: ['r9'] },
  ];
  it.each(missing)('reports missing ids in %j', (op) => {
    expect(apply(demo, { author: human, ops: [op] })).toMatchObject({
      ok: false,
      error: { index: 0, code: 'not_found' },
    });
  });

  it('rejects invalid plugin parameters and param automation for an existing slot', () => {
    const { project } = accepted(demo, [{ op: 'setInstrument', track: 't2', plugin }]);
    const target = { kind: 'param', slot: 's1', param: 'mix' } as const;
    const ops: Op[] = [
      { op: 'setPlugin', track: 't2', slot: 's1', params: { wet: 0.5, mix: 1.1 } },
      { op: 'setLine', track: 't2', target, points: [{ at: 0, value: -0.1 }] },
    ];
    for (const op of ops) {
      expect(apply(project, { author: human, ops: [op] })).toMatchObject({
        ok: false,
        error: { index: 0, code: 'invalid' },
      });
    }
    expect(
      apply(project, {
        author: human,
        ops: [{ op: 'setLine', track: 't1', target, points: [{ at: 0, value: 1 }] }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  const incompatible: Op[] = [
    { op: 'setSkill', region: 'r1', seed: 9 },
    { op: 'detachSkill', region: 'r1' },
    { op: 'relinkSkill', region: 'r1' },
    { op: 'setRegion', region: 'r1', gainDb: 3 },
  ];
  it.each(incompatible)('rejects %j on an incompatible region', (op) => {
    expect(apply(demo, { author: human, ops: [op] })).toMatchObject({
      ok: false,
      error: { index: 0 },
    });
  });

  it('rolls back every earlier edit and id allocation when a later op fails', () => {
    const first: Op = { op: 'addNoteRegion', track: 't1', start: 0, length: PPQ, notes: [note] };
    expect(
      apply(demo, {
        author: human,
        ops: [
          first,
          { op: 'setSkill', region: 'r2', material: ['r3'] },
          {
            op: 'setNotes',
            region: 'r3',
            notes: [
              { id: 'n13', velocity: 1 },
              { id: 'n99', velocity: 1 },
            ],
          },
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: 'not_found', index: 2 } });
    expect(demo).toEqual(demoProject);
    const retry = accepted(demo, [first]);
    expect(retry.created).toEqual(['r3']);
    expect(noteRegion(retry.project, 'r3').notes[0]?.id).toBe('n13');
  });
});
