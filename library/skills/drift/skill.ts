// Layer a played phrase against itself. Whole grid steps move the written note;
// the remaining delay and the player's own timing belong to the performance.
import { curve, defineSkill, number, type SkillNote } from 'kit';

function curveAt(heights: number[], fraction: number): number {
  if (!heights.length) return 0;
  const position = fraction * (heights.length - 1);
  const left = Math.floor(position);
  const a = heights[left]!;
  const b = heights[left + 1] ?? a;
  return a + (b - a) * (position - left);
}

export default defineSkill({
  title: 'Drift',
  description: 'Layer a repeating phrase in voices that fall behind and meet again.',
  controls: {
    copies: number({
      label: 'Voices',
      help: 'How many voices play the phrase, including the voice that stays in time.',
      group: 'Voicing',
      min: 1,
      max: 6,
      step: 1,
      default: 3,
    }),
    interval: number({
      label: 'Interval between voices',
      help: 'Transpose each successive voice by this many semitones from its neighbor.',
      group: 'Voicing',
      min: -12,
      max: 12,
      step: 1,
      default: 0,
      unit: 'semitones',
    }),
    maxDrift: number({
      label: 'Maximum drift',
      help: 'How many beats the last voice can fall behind the first.',
      group: 'Timing',
      min: 0,
      max: 2,
      step: 0.05,
      default: 0.5,
      unit: 'beats',
    }),
    shape: curve({
      label: 'Drift shape',
      help: 'Draw where the voices separate and where they meet over the phrase repetitions.',
      group: 'Timing',
      ends: ['Together', 'Apart'],
      default: [0, 1, 0],
    }),
  },
  generate({ values, value, context, range, material }) {
    const beat = context.beatTicks;
    const grid = beat / 4;
    const phrase: SkillNote[] =
      material.find((region) => region.length) ??
      [60, 63, 67, 65].map((pitch, i) => ({ pitch, start: i * beat, length: beat / 2 }));
    const phraseEnd = phrase.reduce((end, note) => Math.max(end, note.start + note.length), 0);
    const period = Math.max(1, Math.ceil(phraseEnd / beat)) * beat;
    // Sample the final curve point on the last actual attack, even in a partial repetition.
    const lastAttack = phrase.reduce((last, note) => {
      const repetitions = Math.floor((range.length - 1 - note.start) / period);
      return Math.max(last, repetitions * period + note.start);
    }, 0);

    const lastGrid = Math.floor((range.length - 1) / grid) * grid;
    const notes: SkillNote[] = [];
    for (let cycle = 0; cycle < range.length; cycle += period) {
      for (const source of phrase) {
        const at = cycle + source.start;
        if (at >= range.length) continue;
        const fraction = lastAttack > 0 ? at / lastAttack : 0;
        const maxDelay = beat * value('maxDrift', at) * curveAt(values.shape, fraction);
        const voices = Math.min(6, Math.max(1, Math.round(value('copies', at))));
        const interval = Math.round(value('interval', at));
        const base = Math.min(Math.round(at / grid) * grid, lastGrid);
        for (let voice = 0; voice < voices; voice++) {
          const pitch = source.pitch + voice * interval;
          if (pitch < 0 || pitch > 127) continue;
          const delay = Math.round((maxDelay * voice) / Math.max(1, voices - 1));
          const start = base + Math.floor(delay / grid) * grid;
          const onset = at + (source.startOffset ?? 0) + delay;
          const release = onset + source.length + (source.lengthOffset ?? 0);
          const playedStart = Math.max(0, onset);
          const playedEnd = Math.min(range.length, release);
          if (start >= range.length || playedEnd <= playedStart) continue;
          const length = Math.min(source.length, range.length - start);
          notes.push({
            ...(pitch === source.pitch && source.spelling ? { spelling: source.spelling } : {}),
            pitch,
            start,
            length,
            velocity: source.velocity ?? 80,
            startOffset: playedStart - start,
            lengthOffset: playedEnd - playedStart - length,
          });
        }
      }
    }
    return { notes };
  },
});
