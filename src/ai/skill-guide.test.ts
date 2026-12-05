// Ensure the author receives the whole current kit and a complete example from the library.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vite-plus/test';
import { skillGuide } from './skill-guide.ts';

it('includes the exact kit contract and the complete Pulse example', () => {
  const guide = skillGuide();
  for (const path of ['../skills/kit.ts', '../../library/skills/pulse/skill.ts']) {
    expect(guide).toContain(readFileSync(resolve(import.meta.dirname, path), 'utf8'));
  }
});
