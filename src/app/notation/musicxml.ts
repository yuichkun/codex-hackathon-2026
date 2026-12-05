// Project the written notes onto a single voice per region. All staves share the project's
// barlines, even when their regions begin partway through different measures.
import { PPQ, type Note, type NoteRegion, type Project } from '../../core/schema.ts';
import { barTicks, beatTicks, pitchName } from '../../core/time.ts';

interface WrittenNote {
  note: Note;
  start: number;
  end: number;
}

interface Rhythm {
  ticks: number;
  type?: string;
  dot?: boolean;
  tuplet?: 3 | 5;
}

interface Slice {
  at: number;
  rhythm: Rhythm;
  sounding: WrittenNote[];
  tupletStart?: boolean;
  tupletStop?: boolean;
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

const rhythms: Rhythm[] = [];
for (const [index, type] of [
  'half',
  'quarter',
  'eighth',
  '16th',
  '32nd',
  '64th',
  '128th',
  '256th',
].entries()) {
  const ticks = (2 * PPQ) / 2 ** index;
  rhythms.push({ ticks, type }, { ticks: ticks * 1.5, type, dot: true });
  if (['eighth', '16th', '32nd', '64th'].includes(type)) {
    rhythms.push({ ticks: (ticks * 2) / 3, type, tuplet: 3 });
    if (type !== '64th') rhythms.push({ ticks: (ticks * 4) / 5, type, tuplet: 5 });
  }
}
rhythms.sort((a, b) => b.ticks - a.ticks);

function spellDuration(ticks: number): Rhythm {
  const exact = rhythms.find((rhythm) => rhythm.ticks === ticks);
  if (exact) return exact;
  // Split composite durations on their grid. Keep off-grid values exact in divisions, letting
  // the reader infer a glyph when there is no conventional note value for a tick interval.
  const grid = ticks % (PPQ / 12) === 0 ? 3 : ticks % (PPQ / 10) === 0 ? 5 : undefined;
  if (grid || ticks % (PPQ / 64) === 0) {
    const first = rhythms.find(
      (rhythm) => rhythm.ticks < ticks && rhythm.tuplet === grid && Number.isInteger(rhythm.ticks),
    );
    if (first) return first;
  }
  return { ticks };
}

// Simultaneous attacks form a chord. A later attack cuts the entire previous chord short,
// avoiding a second voice. Chord members can otherwise release at their own written ends.
function voice(region: NoteRegion): WrittenNote[][] {
  const groups: WrittenNote[][] = [];
  for (const note of region.notes.toSorted((a, b) => a.start - b.start || a.pitch - b.pitch)) {
    const start = region.start + note.start;
    let group = groups.at(-1);
    if (!group || group[0]!.start !== start) {
      if (group) {
        for (const previous of group) previous.end = Math.min(previous.end, start);
      }
      group = [];
      groups.push(group);
    }
    group.push({ note, start, end: start + note.length });
  }
  return groups;
}

function sliceVoice(region: NoteRegion, first: number, end: number, beat: number): Slice[] {
  const groups = voice(region);
  const slices: Slice[] = [];
  let nextGroup = 0;
  let sounding: WrittenNote[] = [];
  for (let at = first; at < end;) {
    const next = groups[nextGroup];
    if (next && next[0]!.start === at) {
      sounding = next;
      nextGroup++;
    } else {
      sounding = sounding.filter((item) => item.end > at);
    }
    let boundary = Math.min(
      (Math.floor(at / beat) + 1) * beat,
      groups[nextGroup]?.[0]?.start ?? end,
      end,
    );
    for (const item of sounding) boundary = Math.min(boundary, item.end);
    const rhythm = spellDuration(boundary - at);
    slices.push({ at, rhythm, sounding });
    at += rhythm.ticks;
  }
  return slices;
}

function pitchParts(note: Note) {
  const pattern = /^([a-g])([#b]*)(-?\d+)$/i;
  const [, step, signs, octave] =
    pattern.exec(note.spelling?.trim() ?? '') ?? pattern.exec(pitchName(note.pitch))!;
  let alter = 0;
  for (const sign of signs!) alter += sign === '#' ? 1 : -1;
  return { step: step!.toUpperCase(), alter, octave: Number(octave) };
}

// A bracket encloses a rhythmic group, which can contain rests and shorter subdivisions.
// Choose the largest complete group starting here (e.g. 320+160+160+320), retaining the
// shorter group for three consecutive sixteenths. A meter boundary can split a sounding
// member into tied pieces without changing the bracket around it.
function tupletEnd(measure: Slice[], start: number, anchors?: Set<number>) {
  const first = measure[start]!;
  const ratio = first.rhythm.tuplet!;
  const maxSpan = rhythms.find((rhythm) => rhythm.tuplet === ratio)!.ticks * ratio;
  let largest = 0;
  let complete = start;
  let partial = start + 1;
  for (let i = start; i < measure.length; i++) {
    const slice = measure[i]!;
    if (slice.rhythm.tuplet !== ratio || (i > start && anchors?.has(i))) break;
    const span = slice.at + slice.rhythm.ticks - first.at;
    if (span > maxSpan) break;
    largest = Math.max(largest, slice.rhythm.ticks);
    if (span <= largest * ratio) partial = i + 1;
    if (span === largest * ratio) complete = i + 1;
  }
  return { complete, partial };
}

function markTuplets(measure: Slice[], beat: number): void {
  // Reserve complete groups on beats before bracketing partial groups in their lead-in.
  // Skip over the full reserved span: a quintuplet may legitimately cover two beats.
  const anchors = new Set<number>();
  for (let i = 0; i < measure.length; i++) {
    const slice = measure[i]!;
    if (!slice.rhythm.tuplet || slice.at % beat !== 0) continue;
    const { complete } = tupletEnd(measure, i);
    if (complete > i) {
      anchors.add(i);
      i = complete - 1;
    }
  }
  for (let start = 0; start < measure.length;) {
    const first = measure[start]!;
    if (!first.rhythm.tuplet) {
      start++;
      continue;
    }
    const { complete, partial } = tupletEnd(measure, start, anchors);
    const after = complete > start ? complete : partial;
    first.tupletStart = true;
    measure[after - 1]!.tupletStop = true;
    start = after;
  }
}

function renderSlice(slice: Slice, accidentals: Map<string, number>): string {
  const { at, rhythm, sounding } = slice;
  const { ticks, type, dot, tuplet } = rhythm;
  const graphic = type ? `<type>${type}</type>${dot ? '<dot/>' : ''}` : '';
  let modification = '';
  let brackets = '';
  if (tuplet) {
    modification = `<time-modification><actual-notes>${tuplet}</actual-notes><normal-notes>${tuplet === 3 ? 2 : 4}</normal-notes></time-modification>`;
    if (slice.tupletStart) brackets += '<tuplet type="start"/>';
    if (slice.tupletStop) brackets += '<tuplet type="stop"/>';
  }
  const duration = `<duration>${ticks}</duration>`;
  if (!sounding.length) {
    return `<note><rest/>${duration}<voice>1</voice>${graphic}${modification}${brackets ? `<notations>${brackets}</notations>` : ''}</note>`;
  }
  return sounding
    .map(({ note, start, end }, index) => {
      const { step, alter, octave } = pitchParts(note);
      const pitch = `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>`;
      const position = step + octave;
      const attack = at === start;
      let accidental = '';
      if (attack && (accidentals.get(position) ?? 0) !== alter) {
        const symbol = ['flat-flat', 'flat', 'natural', 'sharp', 'double-sharp'][alter + 2];
        if (symbol) accidental = `<accidental>${symbol}</accidental>`;
        accidentals.set(position, alter);
      }
      const ties: string[] = [];
      if (!attack) ties.push('stop');
      if (at + ticks < end) ties.push('start');
      const tie = ties.map((type) => `<tie type="${type}"/>`).join('');
      const marks =
        ties.map((type) => `<tied type="${type}"/>`).join('') + (index === 0 ? brackets : '');
      // The attack keeps the project id. A continuation must not duplicate that XML id.
      const id = attack ? ` id="${escapeXml(note.id)}"` : '';
      return `<note${id}>${index > 0 ? '<chord/>' : ''}${pitch}${duration}${tie}<voice>1</voice>${graphic}${accidental}${modification}${marks ? `<notations>${marks}</notations>` : ''}</note>`;
    })
    .join('');
}

function attributes(project: Project, region: NoteRegion): string {
  const { numerator, denominator } = project.meter;
  const bass =
    region.notes.length > 0 &&
    region.notes.reduce((sum, note) => sum + note.pitch, 0) / region.notes.length < 60;
  return `<attributes><divisions>${PPQ}</divisions><time><beats>${numerator}</beats><beat-type>${denominator}</beat-type></time><clef><sign>${bass ? 'F' : 'G'}</sign><line>${bass ? 4 : 2}</line></clef></attributes>`;
}

export function toMusicXml(project: Project, regions: NoteRegion[]): string {
  const bar = barTicks(project.meter);
  const beat = beatTicks(project.meter);
  const first = regions.length
    ? Math.floor(Math.min(...regions.map((region) => region.start)) / bar) * bar
    : 0;
  const end =
    Math.ceil(Math.max(first + 1, ...regions.map((region) => region.start + region.length)) / bar) *
    bar;
  const partList = regions
    .map(
      (region, index) =>
        `<score-part id="P${index + 1}"><part-name>${escapeXml(region.name ?? region.id)}</part-name></score-part>`,
    )
    .join('');
  const parts = regions
    .map((region, index) => {
      const slices = sliceVoice(region, first, end, beat);
      const measures: string[] = [];
      let cursor = 0;
      for (let start = first; start < end; start += bar) {
        let content = '';
        if (start === first) {
          content += attributes(project, region);
          if (index === 0) {
            content += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${project.tempoBpm}</per-minute></metronome></direction-type><sound tempo="${project.tempoBpm}"/></direction>`;
          }
        }
        const begin = cursor;
        while (cursor < slices.length && slices[cursor]!.at < start + bar) cursor++;
        const measure = slices.slice(begin, cursor);
        const accidentals = new Map<string, number>();
        if (measure.every((slice) => !slice.sounding.length)) {
          content += `<note><rest measure="yes"/><duration>${bar}</duration><voice>1</voice></note>`;
        } else {
          markTuplets(measure, beat);
          content += measure.map((slice) => renderSlice(slice, accidentals)).join('');
        }
        measures.push(`<measure number="${start / bar + 1}">${content}</measure>`);
      }
      return `<part id="P${index + 1}">${measures.join('')}</part>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list>${partList}</part-list>${parts}</score-partwise>`;
}
