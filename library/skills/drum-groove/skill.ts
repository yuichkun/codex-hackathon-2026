// Arrange the first bar of a drum phrase around a swung ride or straight kick riff.
// The center keeps the player's notes. All times use the project's local ticks.
import { defineSkill, xy, type SkillNote } from 'kit';

const kick = 36;
const clap = 38;
const hat = 42;
const ride = 51;
const pads = [kick, clap, 39, hat, 45, 46, 50, ride];

function onset(note: SkillNote): number {
  return note.start + (note.startOffset ?? 0);
}

// A resized skill can be shorter than its material. Fit the written note to the
// new ending while preserving the audible portion of an early or staccato hit.
function fitToEnd(note: SkillNote, end: number): SkillNote {
  const length = Math.min(note.length, end - note.start);
  if (length === note.length) return { ...note };
  const gate = Math.max(1, Math.min(note.length + (note.lengthOffset ?? 0), end - onset(note)));
  const lengthOffset = gate - length;
  return {
    ...note,
    length,
    ...(lengthOffset !== 0 || note.lengthOffset !== undefined ? { lengthOffset } : {}),
  };
}

// Find repeated written timekeeping across this bar. A lone pickup does not
// become part of a quarter-note clock simply because it sits on an eighth.
function writtenClock(source: SkillNote[], end: number, beat: number): Set<SkillNote> {
  const result = new Set<SkillNote>();
  for (const pitch of [hat, ride]) {
    const lane = source.filter((n) => n.pitch === pitch && n.start < end);
    lane.sort((a, b) => onset(a) - onset(b));
    const ordinary = lane.filter((hit, index) => {
      const previous = lane[index - 1];
      const next = lane[index + 1];
      return (
        !hit.startOffset &&
        !hit.lengthOffset &&
        (hit.velocity === undefined || hit.velocity === 96) &&
        (!previous || onset(hit) - onset(previous) > beat / 12) &&
        (!next || onset(next) - onset(hit) > beat / 12)
      );
    });
    for (const [step, phase] of [
      [beat, 0],
      [beat, beat / 2],
      [beat / 2, 0],
    ] as const) {
      const onGrid = (hit: SkillNote) => hit.start >= phase && (hit.start - phase) % step === 0;
      const positions = new Set(lane.filter(onGrid).map((hit) => hit.start));
      const slots = Math.ceil((end - phase) / step);
      if (positions.size < Math.max(3, Math.ceil(slots * 0.8))) continue;
      for (const hit of ordinary) if (onGrid(hit)) result.add(hit);
    }
  }
  return result;
}

// Reduce busy lanes around a pulse. Quiet short flams next to the surviving
// attack travel with it; a separate written 32nd remains a separate stroke.
function thinPhrase(source: SkillNote[], end: number, beat: number): SkillNote[] {
  const omitted = new Set<SkillNote>();
  for (const pitch of pads) {
    const lane = source.filter((n) => n.pitch === pitch && n.start < end);
    const window = pitch === hat || pitch === ride ? beat : 2 * beat;
    if (lane.length <= Math.max(2, 2 * Math.ceil(end / window))) continue;

    const groups = new Map<number, SkillNote[]>();
    for (const hit of lane) {
      const slot = Math.floor(hit.start / window);
      const group = groups.get(slot);
      if (group) group.push(hit);
      else groups.set(slot, [hit]);
    }
    for (const [slot, group] of groups) {
      // Favor the downbeat for the kick, backbeat for the clap. All other
      // voices keep an actual attack near the beginning of their window.
      const target = slot * window + (pitch === clap ? beat : 0);
      const anchor = group.reduce((best, hit) => {
        const distance = Math.abs(onset(hit) - target) - Math.abs(onset(best) - target);
        if (distance === 0) return (hit.velocity ?? 80) > (best.velocity ?? 80) ? hit : best;
        return distance < 0 ? hit : best;
      });
      for (const hit of group) {
        if (Math.abs(onset(hit) - onset(anchor)) > beat / 12) omitted.add(hit);
      }
    }
  }
  return source.filter((hit) => !omitted.has(hit));
}

export default defineSkill({
  title: 'Drum groove',
  description:
    'Keep a played drum phrase or vary its first bar with sparse or dense jazz and metal.',
  controls: {
    xy: xy({
      label: 'Drum groove',
      axes: ['Sparse → dense', 'Jazz → metal'],
      default: [0.5, 0.5],
      help: 'Center plays your input. Move to a corner for swung ride or straight double kick.',
    }),
  },
  generate({ values, context, material, range }) {
    const [density, style] = values.xy;
    const source = material.flat().filter((n) => n.start >= 0 && n.start < range.length);
    if (Math.abs(density - 0.5) <= 0.025 && Math.abs(style - 0.5) <= 0.025) {
      return { notes: source.map((hit) => fitToEnd(hit, range.length)), note: 'Original input' };
    }

    const jazz = style < 0.5;
    const dense = density >= 0.5;
    const beat = context.beatTicks;
    const end = Math.min(range.length, context.barTicks);
    const notes: SkillNote[] = [];
    const occupied = new Set<string>();
    const clock = writtenClock(source, end, beat);
    for (const hit of dense ? source : thinPhrase(source, end, beat)) {
      if (clock.has(hit)) continue;
      const plainKick =
        hit.start < end &&
        hit.pitch === kick &&
        hit.start % beat === 0 &&
        !hit.startOffset &&
        !hit.lengthOffset &&
        (hit.velocity === undefined || hit.velocity === 96);
      const kept = fitToEnd(hit, range.length);
      if (plainKick) kept.velocity = jazz ? 66 : 112;
      notes.push(kept);
      occupied.add(`${hit.start}:${hit.pitch}`);
      occupied.add(`${hit.start + (hit.startOffset ?? 0)}:${hit.pitch}`);
    }

    function stroke(pitch: number, position: number, velocity: number, delay = 0) {
      const start = Math.round(position * beat);
      const startOffset = Math.round(delay * beat);
      const onset = start + startOffset;
      const key = `${onset}:${pitch}`;
      if (onset >= end || occupied.has(key) || occupied.has(`${start}:${pitch}`)) return;
      occupied.add(key);
      const length = Math.min(Math.max(1, Math.round(beat / 8)), end - onset);
      notes.push({ pitch, start, length, velocity, startOffset });
    }

    for (let i = 0; i * beat < end; i++) {
      const backbeat = i % 2 === 1;
      stroke(backbeat ? clap : kick, i, backbeat ? 104 : jazz ? 65 : 113);
      if (jazz) {
        stroke(ride, i, backbeat ? 83 : 73);
        // A written eighth sounds on the last triplet of the beat.
        if (dense || i % 4 === 1) stroke(ride, i + 0.5, 58, 1 / 6);
        if (dense) {
          if (i % 4 !== 2) stroke(kick, i + 0.75, 64);
          if (!backbeat) stroke(clap, i + 0.25, 46);
        }
      } else {
        stroke(hat, i, backbeat ? 96 : 106);
        if (!backbeat) stroke(kick, i + 0.5, 99);
        if (dense) {
          stroke(hat, i + 0.5, 78);
          if (backbeat) {
            stroke(kick, i + 0.5, 101);
            stroke(kick, i + 0.625, 89);
            stroke(clap, i + 0.25, 58);
          } else {
            stroke(kick, i + 0.25, 102);
            stroke(kick, i + 0.375, 91);
            stroke(kick, i + 0.75, 98);
          }
          if (i % 4 === 3) stroke(clap, i + 0.75, 84);
        }
      }
    }
    notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    return { notes, note: `${dense ? 'Dense' : 'Sparse'} ${jazz ? 'jazz' : 'metal'}` };
  },
});
