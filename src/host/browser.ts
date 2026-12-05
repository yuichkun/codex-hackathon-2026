// The host for a plain browser tab: development, demo pages, tests and the cloud. Everything
// stays in the page: no native engine (the page uses the stand-in), no AI, projects kept in
// memory, and the repository's own example skills loaded as modules.
import type { Project } from '../core/schema.ts';
import type { BuiltSkill, HostApi } from './api.ts';

const exampleSkills = import.meta.glob('/library/skills/*/skill.ts');

export function createBrowserHost(): HostApi {
  const projects = new Map<string, { project: Project; modifiedAt: number }>();
  const skills: BuiltSkill[] = Object.entries(exampleSkills).map(([path, load]) => ({
    name: path.split('/').at(-2)!,
    load: async () => ((await load()) as { default: unknown }).default,
    builtAt: Date.now(),
  }));
  return {
    kind: 'browser',
    engine: null,
    ai: null,
    storage: {
      listProjects: async () =>
        [...projects].map(([name, { modifiedAt }]) => ({ name, modifiedAt })),
      loadProject: async (name) => projects.get(name)?.project ?? null,
      saveProject: async (name, project) => {
        projects.set(name, { project, modifiedAt: Date.now() });
      },
      importAudio: async (_project, file) => ({ file: `audio/${file.name}`, durationSec: 0 }),
      pathOf: async (_project, file) => file,
    },
    skills: {
      list: async () => skills,
      onChange: () => () => {},
      libraryPath: async () => 'library/',
    },
  };
}
