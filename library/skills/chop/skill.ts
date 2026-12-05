// Chop: cuts one sample of the library into equal pieces and plays them in a new order.
import { choice, defineSkill, number, seed, text, type SkillSlice } from 'kit';

export default defineSkill({
  title: 'Chop',
  description: 'Cut a sample into equal pieces and play them back in a shuffled order.',
  controls: {
    sample: text({ label: 'Sample name contains', default: '' }),
    pieces: number({ label: 'Pieces', min: 1, max: 32, step: 1, default: 8 }),
    shuffle: number({ label: 'Shuffle', min: 0, max: 1, step: 0.05, default: 0.5 }),
    step: choice({
      label: 'Step',
      options: ['1/16', '1/8', '1/4', '1/2', '1 bar'],
      default: '1/8',
    }),
    order: seed({ label: 'Order', default: 1 }),
  },
  generate(input) {
    const { samples, context, range } = input;
    if (samples.length === 0)
      return {
        notes: [],
        note: 'The sample library is empty: put sound files in <library>/samples/.',
      };
    const wanted = String(input.values.sample).trim().toLowerCase();
    const sample =
      samples.find((item) => wanted && item.name.toLowerCase().includes(wanted)) ??
      samples.find(
        (item) => wanted && item.tags.some((tag) => tag.toLowerCase().includes(wanted)),
      ) ??
      samples.reduce((longest, item) => (item.seconds > longest.seconds ? item : longest));

    const pieces = Math.max(1, Math.round(input.values.pieces));
    const pieceSec = sample.seconds / pieces;
    const steps: Record<string, number> = {
      '1/16': context.ppq / 4,
      '1/8': context.ppq / 2,
      '1/4': context.ppq,
      '1/2': context.ppq * 2,
      '1 bar': context.barTicks,
    };
    const stepTicks = steps[input.values.step] ?? context.ppq / 2;
    const pieceTicks = Math.max(1, Math.round((pieceSec * context.tempoBpm * context.ppq) / 60));

    const audio: SkillSlice[] = [];
    for (let slot = 0, at = 0; at < range.length; slot += 1, at += stepTicks) {
      // In order by default; more shuffle swaps in a random piece more often.
      const piece =
        input.random() < input.values.shuffle ? Math.floor(input.random() * pieces) : slot % pieces;
      audio.push({
        sample: sample.id,
        at,
        length: Math.min(stepTicks, pieceTicks, range.length - at),
        offsetSec: piece * pieceSec,
      });
    }
    return {
      notes: [],
      audio,
      note: `${sample.name}: ${pieces} pieces of ${pieceSec.toFixed(2)} s, ${audio.length} placed.`,
    };
  },
});
