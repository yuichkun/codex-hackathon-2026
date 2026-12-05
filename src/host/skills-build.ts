// Build browser modules from the musician's skill folders. The watcher keeps a catalog for
// the page and publishes only the latest build after a burst of edits.
import { watch } from 'node:fs';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'esbuild';
import { CHANNELS, type BuiltSkill } from './api.ts';
import type { HostContext } from './context.ts';

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function inside(folder: string, file: string): boolean {
  const path = relative(folder, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

function skillImports(folder: string, kit: string): Plugin {
  return {
    name: 'skill-imports',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return;
        if (args.path === 'kit') return { path: kit };
        if (args.path.startsWith('./') || args.path.startsWith('../')) return;
        return { errors: [{ text: `Only kit and relative imports are allowed: ${args.path}` }] };
      });
      builder.onLoad({ filter: /.*/, namespace: 'file' }, async ({ path }) => {
        if (path === kit || inside(folder, await realpath(path))) return;
        return { errors: [{ text: `Import outside the skill folder: ${path}` }] };
      });
    },
  };
}

// Resolve esbuild as an installed Node package at runtime: its native executable must
// stay next to the package even when the Electron main process is bundled into one file.
const esbuildPackage = 'esbuild';

export async function buildSkill(folder: string, repo: string): Promise<BuiltSkill> {
  const result: BuiltSkill = { name: basename(folder), builtAt: Date.now() };
  try {
    const entry = join(folder, 'skill.ts');
    try {
      if (!(await lstat(folder)).isDirectory()) return result;
      await lstat(entry);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return result;
      throw error;
    }
    const root = await realpath(folder);
    const readme = join(folder, 'README.md');
    try {
      const file = await realpath(readme);
      if (!inside(root, file)) throw new Error(`README outside the skill folder: ${readme}`);
      result.readme = await readFile(file, 'utf8');
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }

    const esbuild: typeof import('esbuild') = await import(esbuildPackage);
    const build = await esbuild.build({
      entryPoints: ['./skill.ts'],
      absWorkingDir: root,
      format: 'esm',
      platform: 'browser',
      bundle: true,
      write: false,
      metafile: true,
      logLevel: 'silent',
      logOverride: { 'unsupported-dynamic-import': 'error', 'unsupported-require-call': 'error' },
      tsconfigRaw: {},
      plugins: [skillImports(root, resolve(repo, 'src/skills/kit.ts'))],
    });
    const module = Object.values(build.metafile.outputs).find((output) => output.entryPoint);
    // CommonJS interop synthesizes a default even when the skill has no ES module export.
    const entryFormat = module?.entryPoint && build.metafile.inputs[module.entryPoint]?.format;
    if (entryFormat !== 'esm' || !module?.exports.includes('default')) {
      throw new Error(`${entry}: expected a default export for the skill`);
    }
    result.code = build.outputFiles[0]!.text;
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error);
  }
  return result;
}

async function folderNames(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function seedSkills(root: string, repo: string): Promise<void> {
  try {
    await lstat(root);
    return;
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
  }

  const samples = join(repo, 'library/skills');
  let names: string[] = [];
  try {
    names = await folderNames(samples);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
  }
  if (!names.length) {
    await mkdir(root, { recursive: true });
    return;
  }

  // Publish the first complete catalog together. A failed copy can be retried on startup.
  const library = dirname(root);
  await mkdir(library, { recursive: true });
  const stage = await mkdtemp(join(library, '.seed-skills-'));
  try {
    for (const name of names) {
      await cp(join(samples, name), join(stage, name), { recursive: true });
    }
    try {
      await rename(stage, root);
    } catch (error) {
      // Another host may have finished initializing this library first.
      if (!hasCode(error, 'ENOTEMPTY') && !hasCode(error, 'EEXIST')) throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function watchSkills(
  paths: HostContext['paths'],
  onChange: (skill: BuiltSkill) => void,
) {
  const root = join(paths.library, 'skills');
  await seedSkills(root, paths.repo);
  const catalog = new Map<string, BuiltSkill>();
  // null identifies an initial scan; a timeout identifies a particular edit.
  const pending = new Map<string, NodeJS.Timeout | null>();
  let closed = false;

  async function refresh(name: string, timer: NodeJS.Timeout | null) {
    const skill = await buildSkill(join(root, name), paths.repo);
    if (closed || pending.get(name) !== timer) return;
    pending.delete(name);
    if (skill.code !== undefined || skill.error !== undefined) catalog.set(name, skill);
    else if (!catalog.delete(name)) return;
    if (timer) onChange(skill);
  }

  function schedule(name: string) {
    if (closed) return;
    clearTimeout(pending.get(name) ?? undefined);
    const timer = setTimeout(() => void refresh(name, timer), 80);
    pending.set(name, timer);
  }

  const watcher = watch(root, { recursive: true, persistent: false }, (_, filename) => {
    if (filename) {
      const [name] = filename.split(sep);
      if (name) schedule(name);
    } else {
      // Some platforms omit the filename. Include prior names so deletions are reported.
      void folderNames(root).then(
        (names) => {
          for (const name of new Set([...catalog.keys(), ...pending.keys(), ...names]))
            schedule(name);
        },
        (error: unknown) => console.error('Could not rescan the skill library', error),
      );
    }
  });

  function close() {
    closed = true;
    watcher.close();
    for (const timer of pending.values()) {
      if (timer) clearTimeout(timer);
    }
    pending.clear();
  }

  let watchError: Error | undefined;
  watcher.on('error', (error) => {
    watchError = error;
    close();
    console.error('Could not watch the skill library', error);
  });

  try {
    const names = await folderNames(root);
    await Promise.all(
      names.map((name) => {
        if (pending.has(name)) return;
        pending.set(name, null);
        return refresh(name, null);
      }),
    );
  } catch (error) {
    close();
    throw error;
  }
  return {
    list: async () => {
      if (watchError) throw watchError;
      // try_skill can arrive before the filesystem has even delivered the edit event.
      // Build a fresh snapshot for this request; the watcher still publishes UI updates.
      const names = await folderNames(root);
      const current = await Promise.all(
        names.map((name) => buildSkill(join(root, name), paths.repo)),
      );
      return current
        .filter((skill) => skill.code !== undefined || skill.error !== undefined)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    close,
  };
}

export function register(context: HostContext): void {
  const catalog = watchSkills(context.paths, (skill) => {
    context.window()?.webContents.send(CHANNELS.skillChanged, skill);
  });
  // Initialization can fail before the page asks. Preserve the error for the IPC caller.
  void catalog.catch((error: unknown) => console.error('Could not start the skill library', error));
  context.ipcMain.handle(CHANNELS.skills, async (_, method: string) => {
    if (method === 'libraryPath') return resolve(context.paths.library);
    if (method === 'list') return (await catalog).list();
    throw new Error(`Unknown skills method: ${method}`);
  });
}
