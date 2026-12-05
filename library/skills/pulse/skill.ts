// Divide each beat into equal strokes at one pitch. Sample density once per
// beat so its line can change the subdivision without shifting the next beat.
import { choice, defineSkill, number, pitch, type SkillNote } from 'kit';

export default defineSkill({
  title: 'Pulse',
  description: 'Repeat one pitch. Draw a density line to turn a steady beat into a roll.',
  controls: {
    pitch: pitch({
      label: 'Pitch',
      help: 'Choose the note that repeats on every stroke.',
      group: 'Melody',
      default: 48,
    }),
    density: number({
      label: 'Strokes per beat',
      help: 'Divide each beat into this many equal strokes.',
      group: 'Rhythm',
      min: 1,
      max: 8,
      step: 1,
      default: 2,
      unit: 'strokes/beat',
    }),
    accent: choice({
      label: 'Accent',
      help: 'Emphasize the start of the beat, lean into its last stroke, or play evenly.',
      group: 'Rhythm',
      options: ['Downbeat', 'Build', 'Even'],
      default: 'Downbeat',
    }),
  },
  generate({ context, range, values, value }) {
    const notes: SkillNote[] = [];
    const beat = context.beatTicks;
    for (let at = 0; at < range.length; at += beat) {
      const count = Math.max(1, Math.min(8, Math.round(value('density', at))));
      for (let stroke = 0; stroke < count; stroke++) {
        const start = at + Math.round((stroke * beat) / count);
        if (start >= range.length) break;
        const next = at + Math.round(((stroke + 1) * beat) / count);
        const length = Math.min(range.length, next) - start;
        let velocity = 82;
        if (values.accent === 'Downbeat') velocity = stroke === 0 ? 106 : 72;
        if (values.accent === 'Build') {
          velocity = count === 1 ? 106 : Math.round(64 + (42 * stroke) / (count - 1));
        }
        notes.push({
          pitch: values.pitch,
          start,
          length,
          lengthOffset: -Math.floor(length / 2),
          velocity,
        });
      }
    }
    return { notes };
  },
});
