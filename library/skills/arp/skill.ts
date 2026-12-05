// Walk the selected chord tones inside a register. The written notes keep their
// grid values while the gate and dynamics shape how the phrase is played.
import { choice, curve, defineSkill, number, pitch, pitchSet, type SkillNote } from 'kit';

const quartersPerStep: Record<string, number> = {
  Quarter: 1,
  Eighth: 1 / 2,
  'Eighth triplet': 1 / 3,
  Sixteenth: 1 / 4,
};

function velocityAt(shape: number[], position: number): number {
  const point = position * Math.max(0, shape.length - 1);
  const left = Math.floor(point);
  const low = shape[left] ?? 0.5;
  const high = shape[left + 1] ?? low;
  const height = low + (high - low) * (point - left);
  return Math.round(44 + 68 * Math.max(0, Math.min(1, height)));
}

export default defineSkill({
  title: 'Arpeggio',
  description:
    'Turn a chord into a repeating line within a chosen register, with a drawn dynamic contour.',
  controls: {
    chord: pitchSet({
      label: 'Chord tones',
      help: 'Choose the pitch classes that can sound in any octave.',
      group: 'Harmony',
      default: [0, 4, 7],
    }),
    low: pitch({
      label: 'Low note',
      help: 'Set the lower edge of the arpeggio register.',
      group: 'Harmony',
      default: 60,
    }),
    high: pitch({
      label: 'High note',
      help: 'Set the upper edge of the arpeggio register.',
      group: 'Harmony',
      default: 72,
    }),
    direction: choice({
      label: 'Direction',
      help: 'Choose how the line moves between the available notes.',
      group: 'Pattern',
      options: ['Up', 'Down', 'Up and down', 'Random'],
      default: 'Up',
    }),
    noteValue: choice({
      label: 'Note value',
      help: 'Choose the written distance between attacks.',
      group: 'Pattern',
      options: Object.keys(quartersPerStep),
      default: 'Eighth',
    }),
    gate: number({
      label: 'Gate',
      help: 'Set the percentage of each written note that sounds.',
      group: 'Expression',
      min: 5,
      max: 100,
      step: 1,
      unit: '%',
      default: 80,
    }),
    dynamics: curve({
      label: 'Dynamics',
      help: 'Shape the strength of the attacks from the start to the end of the region.',
      group: 'Expression',
      ends: ['Soft', 'Strong'],
      default: [0.25, 1, 0.25],
    }),
  },
  generate({ values, value, range, context, random }) {
    const pitches: number[] = [];
    const low = Math.max(0, Math.ceil(Math.min(values.low, values.high)));
    const high = Math.min(127, Math.floor(Math.max(values.low, values.high)));
    for (let midi = low; midi <= high; midi++) {
      if (values.chord.includes(midi % 12)) pitches.push(midi);
    }
    const notes: SkillNote[] = [];
    if (pitches.length === 0) return { notes };

    if (values.direction === 'Down') pitches.reverse();
    if (values.direction === 'Up and down') pitches.push(...pitches.slice(1, -1).reverse());
    const step = Math.max(1, Math.round(context.ppq * (quartersPerStep[values.noteValue] ?? 0.5)));
    for (let start = 0; start < range.length; start += step) {
      const index =
        values.direction === 'Random'
          ? Math.floor(random() * pitches.length)
          : notes.length % pitches.length;
      const length = Math.min(step, range.length - start);
      const gate = Math.max(0.05, Math.min(1, value('gate', start) / 100));
      const played = Math.max(1, Math.round(length * gate));
      notes.push({
        start,
        length,
        pitch: pitches[index]!,
        lengthOffset: played - length,
        velocity: velocityAt(values.dynamics, start / range.length),
      });
    }
    return { notes };
  },
});
