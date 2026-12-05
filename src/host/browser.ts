// The host for a plain browser tab: development, demo pages, tests and the cloud. Everything
// stays in the page: no native engine (the page uses the stand-in), no AI, projects kept in
// memory, and the repository's own example skills loaded as modules.
import type { Project } from '../core/schema.ts';
import type { BuiltSkill, HostApi } from './api.ts';
import { createBrowserAudio } from './browser-audio.ts';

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
    voice: null,
    engine: null,
    ai: null,
    generate: null,
    samples: {
      list: async () => [],
      bytes: async () => {
        throw new Error('Unknown sample.');
      },
      onChange: () => () => {},
    },
    storage: {
      listProjects: async () =>
        [...projects].map(([name, { modifiedAt }]) => ({ name, modifiedAt })),
      loadProject: async (name) => projects.get(name)?.project ?? null,
      saveProject: async (name, project) => {
        projects.set(name, { project, modifiedAt: Date.now() });
      },
      ...createBrowserAudio(),
    },
    skills: {
      list: async () => skills,
      onChange: () => () => {},
      libraryPath: async () => 'library/',
    },
  };
}
