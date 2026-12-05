// Exercise the AI's skill preview through a simulated host build and the real skill runtime.
// A preview can read the current song, but generating notes must leave the song and history intact.
import { expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { PPQ } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import type { BuiltSkill, HostSkills } from '../host/api.ts';
import { defineSkill, number, pitch } from '../skills/kit.ts';
import { createToolSkills } from './skills-deps.ts';

const rule = defineSkill({
  title: 'Two-note response',
  description: 'Answer a note with an interval.',
  controls: {
    root: pitch({ label: 'Starting pitch', default: 60 }),
    interval: number({
      label: 'Interval',
      help: 'Distance of the answer',
      min: 1,
      max: 12,
      step: 1,
      default: 7,
    }),
  },
  generate({ values }) {
    return {
      notes: [
        { pitch: values.root, start: 0, length: PPQ / 4 },
        { pitch: values.root + values.interval, start: PPQ / 2, length: PPQ / 4 },
      ],
    };
  },
});
const build: BuiltSkill = { name: 'response', builtAt: 1, load: async () => rule };
const input = { skill: 'response', values: {}, lengthTicks: PPQ * 2 };

function setup() {
  const list = vi.fn<HostSkills['list']>().mockResolvedValue([build]);
  const host: HostSkills = {
    list,
    libraryPath: async () => '/music-library',
    onChange: () => () => {},
  };
  const store = createStore(demoProject);
  return { skills: createToolSkills(host, store), store, list };
}

it('previews with the current score and control defaults without editing the piece', async () => {
  const { skills, list, store } = setup();
  const generate = vi.fn(rule.generate);
  list.mockResolvedValue([{ ...build, load: async () => ({ ...rule, generate }) }]);
  store.setSession({
    playhead: PPQ,
    selection: { ...store.session.selection, tracks: ['t2'], regions: ['r1'] },
  });
  const before = store.project;

  const result = await skills.trySkill({ ...input, values: { root: 62 }, seed: 19 });
  expect(result.ok).toBe(true);
  expect(result.text).toMatch(/2 notes/i);
  expect(result.text).toMatch(/pitch range[^\n]*D4[^\n]*A4/i);
  expect(result.text).toMatch(/first notes[\s\S]*D4[\s\S]*A4/i);
  expect(result.text).toContain('0.5');
  expect(generate).toHaveBeenCalledOnce();
  expect(generate.mock.calls[0]![0]).toMatchObject({
    values: { root: 62, interval: 7 },
    seed: 19,
    range: { length: 2 * PPQ },
    context: {
      ppq: PPQ,
      tempoBpm: 100,
      meter: { numerator: 4, denominator: 4 },
      regionStart: PPQ,
      track: { id: 't2' },
    },
  });
  expect(generate.mock.calls[0]![0].material[0]?.[0]).toMatchObject({ pitch: 60, start: 0 });
  expect(store.project).toBe(before);
  expect(store.history).toHaveLength(0);
});

it('reports the placement error for a note past the region end and accepts the corrected note', async () => {
  const { skills, list, store } = setup();
  const trial = { ...input, lengthTicks: 4 * PPQ };
  let length = 2 * PPQ;
  list.mockResolvedValue([
    {
      ...build,
      load: async () => ({
        ...rule,
        generate: () => ({ notes: [{ pitch: 60, start: 3 * PPQ, length }] }),
      }),
    },
  ]);
  const before = structuredClone(store.project);

  expect(await skills.trySkill(trial)).toEqual({
    ok: false,
    text: 'Move or shorten the written note so that it ends within the region.',
  });
  expect(store.project).toEqual(before);
  expect(store.history).toHaveLength(0);

  length = PPQ;
  expect(await skills.trySkill(trial)).toEqual({
    ok: true,
    text: expect.stringContaining('C4 at 3 length 1'),
  });
  expect(store.project).toEqual(before);
  expect(store.history).toHaveLength(0);
});

it('awaits the pending host build after a rewrite and previews the new output', async () => {
  const { skills, list } = setup();
  expect((await skills.trySkill(input)).text).toMatch(/2 notes/i);

  let finishBuild!: (builds: BuiltSkill[]) => void;
  list.mockReturnValueOnce(
    new Promise((resolve) => {
      finishBuild = resolve;
    }),
  );
  const preview = skills.trySkill(input);
  const rewritten = {
    ...rule,
    generate: () => ({ notes: [{ pitch: 82, start: 0, length: PPQ }] }),
  };
  finishBuild([{ ...build, builtAt: 2, load: async () => rewritten }]);
  const result = await preview;
  expect(result.ok).toBe(true);
  expect(result.text).toMatch(/1 note/i);
  expect(result.text).toContain('A#5');
});

it('returns build and rule errors and reports a removed skill after a successful preview', async () => {
  const { skills, list } = setup();
  expect((await skills.trySkill(input)).ok).toBe(true);
  list.mockResolvedValue([{ name: build.name, builtAt: 2, error: 'Expected a note array' }]);
  expect(await skills.trySkill(input)).toMatchObject({
    ok: false,
    text: expect.stringContaining('Expected a note array'),
  });
  list.mockResolvedValue([
    {
      ...build,
      builtAt: 3,
      load: async () => ({
        ...rule,
        generate() {
          throw new Error('Choose a longer phrase');
        },
      }),
    },
  ]);
  expect(await skills.trySkill(input)).toMatchObject({
    ok: false,
    text: expect.stringContaining('Choose a longer phrase'),
  });
  list.mockResolvedValue([]);
  expect(await skills.trySkill(input)).toMatchObject({
    ok: false,
    text: expect.stringContaining('response'),
  });
});

it('lists the musical idea and the controls available to the musician', async () => {
  const { skills } = setup();
  const listing = await skills.list();
  for (const detail of [
    'response',
    rule.title,
    rule.description,
    'interval',
    'Distance of the answer',
    'default',
    'min',
    'max',
  ]) {
    expect(listing).toContain(detail);
  }
});
