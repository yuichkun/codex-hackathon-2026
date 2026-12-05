// The in-app author reads the same kit and working example that the app builds.
import kitSource from '../skills/kit.ts?raw';
import pulseSource from '../../library/skills/pulse/skill.ts?raw';

export function skillGuide(): string {
  return [
    '# Write a skill in the music library',
    'Your working directory is the library. Write skills/<name>/skill.ts and skills/<name>/README.md. The folder name is the skill ID used by the tools. In the README, explain the musical idea and what each control changes.',
    "Import defineSkill from 'kit' and default-export the result of defineSkill({ ... }). Use only 'kit' and relative imports of modules bundled in this skill folder. The host rebuilds the folder when its files change.",
    'Give each musical decision the musician will want to revisit a labeled control. For example, a canon might offer the time between entries and the amount of drift. Read a changing number control with value(name, at).',
    'Keep generate pure and deterministic. Use the input context, material and seeded random(). Keep written starts and lengths on the rhythmic grid in integer ticks relative to the region. Put expressive timing in startOffset and lengthOffset, and accents in velocity.',
    'After each edit, call try_skill with the folder name, a length in quarter notes and representative values. Check the note count, pitch range and first notes. If the build or rule reports an error, fix the skill and try again.',
    'Once the preview fits the request, use apply_ops with a placeSkill operation. Choose the track, start, length and any material region IDs from get_project. Use the created region ID with set_focus to show its controls. To adjust an existing placement, use setSkill.',
    '',
    '## Full kit API',
    '```ts',
    kitSource,
    '```',
    '',
    '## Complete example from library/skills/pulse/skill.ts',
    '```ts',
    pulseSource,
    '```',
  ].join('\n');
}
