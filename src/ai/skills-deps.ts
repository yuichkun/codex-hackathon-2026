// Authoring tools preview a freshly built rule against a private project snapshot.
// Each request owns its runtime, so a trial never interrupts a skill playing in the editor.
import { apply } from '../core/apply.ts';
import type { Store } from '../core/ops.ts';
import { pitchName, ticksToQuarters } from '../core/time.ts';
import type { BuiltSkill, HostSkills } from '../host/api.ts';
import { buildSkillInput } from '../skills/input.ts';
import type { SkillOutput } from '../skills/kit.ts';
import { createSkillRuntime, type SkillRuntime } from '../skills/runtime.ts';
import type { SkillDescription } from '../skills/worker.ts';
import type { ToolSkills } from './handlers.ts';
import { skillGuide } from './skill-guide.ts';

type Editor = Pick<Store, 'project' | 'session'>;
type Trial = Parameters<ToolSkills['trySkill']>[0];

function placePreview(editor: Editor, trial: Trial) {
  let { project } = editor;
  const { session } = editor;
  const author = { kind: 'ai', agent: 'preview' } as const;
  const selected = project.tracks.find((track) => track.id === session.selection.tracks[0]);
  const focused = project.tracks.find((track) =>
    track.regions.some((region) => region.id === session.focusedRegion),
  );
  let trackId = (selected ?? focused ?? project.tracks[0])?.id;
  if (!trackId) {
    const added = apply(project, { author, ops: [{ op: 'addTrack', name: 'Preview' }] });
    if (!added.ok) throw new Error(added.error.message);
    project = added.project;
    trackId = added.created[0]!;
  }
  const selection = session.selection.regions.length
    ? session.selection.regions
    : [session.focusedRegion];
  const material = selection.filter((id): id is string =>
    project.tracks.some((track) =>
      track.regions.some((region) => region.id === id && region.kind === 'notes'),
    ),
  );
  const placed = apply(project, {
    author,
    ops: [
      {
        op: 'placeSkill',
        track: trackId,
        skill: trial.skill,
        values: trial.values,
        seed: trial.seed,
        material,
        start: session.selection.range?.start ?? session.playhead,
        length: trial.lengthTicks,
      },
    ],
  });
  if (!placed.ok) throw new Error(placed.error.message);
  return { project: placed.project, region: placed.created[0]! };
}

function summarize({ notes, note }: SkillOutput): string {
  const lines = [`${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`];
  if (notes.length) {
    let low = 127;
    let high = 0;
    for (const { pitch } of notes) {
      low = Math.min(low, pitch);
      high = Math.max(high, pitch);
    }
    lines.push(`Pitch range: ${pitchName(low)}–${pitchName(high)}`);
    const first = notes.toSorted((a, b) => a.start - b.start).slice(0, 8);
    lines.push(
      'First notes (quarter notes): ' +
        first
          .map(
            ({ pitch, start, length }) =>
              `${pitchName(pitch)} at ${ticksToQuarters(start)} length ${ticksToQuarters(length)}`,
          )
          .join(', '),
    );
  }
  if (note) lines.push(note);
  return lines.join('\n');
}

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

export function createToolSkills(host: HostSkills, editor: Editor): ToolSkills {
  async function withBuild<T>(
    built: BuiltSkill,
    use: (runtime: SkillRuntime, description: SkillDescription) => T | Promise<T>,
  ): Promise<T> {
    if (built.error) throw new Error(built.error);
    const runtime = createSkillRuntime();
    try {
      await runtime.setSkill(built);
      return await use(runtime, await runtime.describe(built.name));
    } finally {
      await runtime.setSkill({ name: built.name, builtAt: built.builtAt });
    }
  }

  return {
    async list() {
      const entries: string[] = [];
      for (const built of await host.list()) {
        try {
          entries.push(
            await withBuild(built, (_, description) =>
              JSON.stringify({ name: built.name, ...description }),
            ),
          );
        } catch (reason) {
          entries.push(JSON.stringify({ name: built.name, error: errorText(reason) }));
        }
      }
      return entries.join('\n') || 'No skills.';
    },
    async guide() {
      return `Library folder: ${await host.libraryPath()}\n\n${skillGuide()}`;
    },
    async trySkill(trial) {
      try {
        const built = (await host.list()).find(({ name }) => name === trial.skill);
        if (!built) throw new Error(`Unknown skill: ${trial.skill}. Check the skill folder name.`);
        const text = await withBuild(built, async (runtime, { controls }) => {
          const { project, region } = placePreview(editor, trial);
          const output = await runtime.run(built.name, buildSkillInput(project, region, controls));
          const written = apply(project, {
            author: { kind: 'skill', region },
            derived: true,
            ops: [
              { op: 'replaceNotes', region, notes: output.notes, controllers: output.controllers },
            ],
          });
          if (!written.ok) throw new Error(written.error.message);
          return summarize(output);
        });
        return { ok: true, text };
      } catch (reason) {
        return { ok: false, text: errorText(reason) };
      }
    },
  };
}
