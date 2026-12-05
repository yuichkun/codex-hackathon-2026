// Exercise the skill builder and watcher against the same folder layout the Mac host uses.
// The fixtures are local and the tests run without an Electron window.
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { BuiltSkill } from './api.ts';
import { buildSkill, watchSkills } from './skills-build.ts';

let root: string;
let repo: string;
let library: string;
let folder: string;
let watcher: Awaited<ReturnType<typeof watchSkills>> | undefined;

async function write(path: string, source: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, source);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'skills-build-'));
  repo = join(root, 'repo');
  library = join(root, 'library');
  folder = join(library, 'skills', 'pulse');
});

afterEach(async () => {
  watcher?.close();
  watcher = undefined;
  await rm(root, { recursive: true, force: true });
});

describe('buildSkill', () => {
  it('bundles kit and a relative module into a self-contained ES module with its README', async () => {
    await mkdir(join(repo, 'src/skills'), { recursive: true });
    await copyFile(new URL('../skills/kit.ts', import.meta.url), join(repo, 'src/skills/kit.ts'));
    await write(join(folder, 'parts/title.ts'), 'export const title: string = "Pulse";');
    await write(
      join(folder, 'skill.ts'),
      `import { defineSkill } from 'kit';
       import { title } from './parts/title';
       export default defineSkill({
         title, description: 'A single pulse.', controls: {},
         generate() { return { notes: [{ pitch: 60, start: 0, length: 120 }] }; },
       });`,
    );
    await write(join(folder, 'README.md'), 'A single pulse.\n');
    const built = await buildSkill(folder, repo);
    expect(built).toMatchObject({ name: 'pulse', readme: 'A single pulse.\n' });
    expect(built.builtAt).toBeGreaterThan(0);
    expect(built.error).toBeUndefined();
    expect(built.code).toBeTypeOf('string');
    const moduleUrl = 'data:text/javascript,' + encodeURIComponent(built.code ?? '');
    const { default: skill }: { default: { title: string; generate(): unknown } } = await import(
      /* @vite-ignore */ moduleUrl
    );
    expect(skill.title).toBe('Pulse');
    expect(skill.generate()).toEqual({ notes: [{ pitch: 60, start: 0, length: 120 }] });
  });

  it('reports the import and its source location for an installed package other than kit', async () => {
    await write(join(folder, 'node_modules/chords/index.js'), 'export const root = 60;');
    await write(join(folder, 'skill.ts'), "export { root as default } from 'chords';");
    const built = await buildSkill(folder, repo);
    expect(built.code).toBeUndefined();
    expect(built.error).toContain('chords');
    expect(built.error).toMatch(/skill\.ts:1/);
  });

  it.each([
    ['a named export', 'export const title = "Draft";'],
    ['a CommonJS export', 'exports.title = "Draft";'],
  ])('reports the entry file when the skill has only %s', async (_, source) => {
    await write(join(folder, 'skill.ts'), source);
    const built = await buildSkill(folder, repo);
    expect(built.code).toBeUndefined();
    expect(built.error).toContain('skill.ts');
    expect(built.error).toMatch(/default export/i);
  });

  it('reports syntax errors at the broken source line', async () => {
    await write(join(folder, 'skill.ts'), '// Pulse\nexport default }');
    const built = await buildSkill(folder, repo);
    expect(built.code).toBeUndefined();
    expect(built.error).toMatch(/skill\.ts:2/);
  });
});

describe('watchSkills', () => {
  it('lists the current source immediately after creation, a helper edit, and a build error', async () => {
    watcher = await watchSkills({ library, repo }, () => {});
    const helper = join(folder, 'melody.ts');
    await write(helper, 'export const pitch = 60;');
    await write(join(folder, 'skill.ts'), 'export { pitch as default } from "./melody";');
    expect((await watcher.list())[0]?.code).toContain('60');
    await write(helper, 'export const pitch = 72;');
    expect((await watcher.list())[0]?.code).toContain('72');
    await write(helper, 'export const pitch = ;');
    expect(await watcher.list()).toMatchObject([{ name: 'pulse', error: expect.any(String) }]);
  });

  it("seeds a fresh library and preserves the musician's edits on restart", async () => {
    const sample = join(repo, 'library/skills/pulse');
    await write(join(sample, 'README.md'), 'Sample pulse.\n');
    await write(join(sample, 'skill.ts'), 'export default "Sample pulse";');
    watcher = await watchSkills({ library, repo }, () => {});
    expect(await watcher.list()).toMatchObject([{ name: 'pulse', readme: 'Sample pulse.\n' }]);
    expect(await readFile(join(folder, 'skill.ts'), 'utf8')).toBe('export default "Sample pulse";');
    watcher.close();
    watcher = undefined;

    await write(join(folder, 'README.md'), 'My pulse.\n');
    watcher = await watchSkills({ library, repo }, () => {});
    expect(await watcher.list()).toMatchObject([{ name: 'pulse', readme: 'My pulse.\n' }]);
    expect(await readFile(join(folder, 'README.md'), 'utf8')).toBe('My pulse.\n');
  });

  it('keeps a deleted sample out of the catalog after restart', async () => {
    await write(join(repo, 'library/skills/pulse/skill.ts'), 'export default "Pulse";');
    const events: BuiltSkill[] = [];
    watcher = await watchSkills({ library, repo }, (skill) => events.push(skill));
    expect(await watcher.list()).toMatchObject([{ name: 'pulse' }]);

    await rm(folder, { recursive: true });
    await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 3000 });
    expect(events[0]).toMatchObject({ name: 'pulse' });
    expect(events[0]?.code).toBeUndefined();
    expect(events[0]?.error).toBeUndefined();
    expect(await watcher.list()).toEqual([]);
    watcher.close();
    watcher = undefined;

    watcher = await watchSkills({ library, repo }, () => {});
    expect(await watcher.list()).toEqual([]);
    await expect(readFile(join(folder, 'skill.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('notifies once for a burst of edits and removes deleted entries from the list', async () => {
    const events: BuiltSkill[] = [];
    watcher = await watchSkills({ library, repo }, (skill) => events.push(skill));
    const active = watcher;
    expect(await active.list()).toEqual([]);
    const entry = join(folder, 'skill.ts');
    const helper = join(folder, 'parts/title.ts');
    await write(helper, 'export const title = "First";');
    await write(entry, 'export { title as default } from "./parts/title";');
    await vi.waitFor(() => expect(events.at(-1)?.code).toContain('First'), { timeout: 3000 });
    events.length = 0;

    await write(helper, 'export const title = "Second";');
    await write(helper, 'export const title = "Final pulse";');
    await vi.waitFor(() => expect(events.at(-1)?.code).toContain('Final pulse'), { timeout: 3000 });
    expect(events).toHaveLength(1);

    await write(join(folder, 'README.md'), 'Listen again.');
    await vi.waitFor(() => expect(events.at(-1)?.readme).toBe('Listen again.'), { timeout: 3000 });
    expect(events).toHaveLength(2);
    expect(await active.list()).toMatchObject([{ name: 'pulse', readme: 'Listen again.' }]);

    await rm(entry);
    await vi.waitFor(() => expect(events).toHaveLength(3), { timeout: 3000 });
    const removed = events.at(-1);
    expect(removed?.name).toBe('pulse');
    expect(removed?.code).toBeUndefined();
    expect(removed?.error).toBeUndefined();
    expect(await active.list()).toEqual([]);
  });
});
