// Exercise the written score independently of how the same notes are performed.
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import { VerovioToolkit } from 'verovio/esm';
import createVerovioModule from 'verovio/wasm';
import { emptyProject, type Note, type NoteRegion, PPQ } from '../../core/schema.ts';
import { toMusicXml } from './musicxml.ts';

const project = emptyProject();
const bar = 4 * PPQ;

function note(id: string, start: number, length: number, pitch = 60): Note {
  return { id, start, length, pitch, velocity: 90, startOffset: 0, lengthOffset: 0 };
}

function region(notes: Note[], length = bar): NoteRegion {
  return {
    id: 'r1',
    kind: 'notes',
    start: 0,
    length,
    mute: false,
    source: { kind: 'manual' },
    controllers: [],
    notes,
  };
}

function notesIn(xml: string): string[] {
  return xml.match(/<note\b[^>]*>[\s\S]*?<\/note>/g) ?? [];
}

function duration(xml: string): number {
  return Number(/<duration>(\d+)<\/duration>/.exec(xml)?.[1]);
}

function divisions(xml: string): number {
  return Number(/<divisions>(\d+)<\/divisions>/.exec(xml)?.[1]);
}

describe('toMusicXml', () => {
  it('keeps an identical score when performance timing and velocity change', () => {
    const written = region([note('n1', 0, PPQ), note('n2', PPQ, PPQ / 2, 61)]);
    const played = {
      ...written,
      notes: written.notes.map((n) => ({
        ...n,
        velocity: 48,
        startOffset: -17,
        lengthOffset: 29,
      })),
    };
    expect(toMusicXml(project, [played])).toBe(toMusicXml(project, [written]));
  });

  it.each([PPQ, bar])('ties across the boundary at tick %i', (boundary) => {
    const xml = toMusicXml(project, [region([note('n1', boundary - PPQ / 2, PPQ)], 2 * bar)]);
    const pitched = notesIn(xml).filter((n) => n.includes('<pitch>'));
    expect(pitched.map(duration)).toEqual([divisions(xml) / 2, divisions(xml) / 2]);
    expect(pitched[0]).toMatch(/<note\b[^>]*\bid="n1"/);
    expect(pitched[0]).toMatch(/<tied\b[^>]*type="start"/);
    expect(pitched[1]).toMatch(/<tied\b[^>]*type="stop"/);
    if (boundary === bar) {
      expect(xml.indexOf('</measure>')).toBeGreaterThan(xml.indexOf(pitched[0]!));
      expect(xml.indexOf('</measure>')).toBeLessThan(xml.indexOf(pitched[1]!));
    }
  });

  it('fills the leading, internal and trailing gaps with rests', () => {
    const xml = toMusicXml(project, [
      region([note('n2', PPQ * 2, PPQ), note('n1', PPQ / 2, PPQ / 2)]),
    ]);
    const written = notesIn(xml);
    expect(written.map((n) => n.includes('<rest'))).toEqual([true, false, true, false, true]);
    const q = divisions(xml);
    expect(written.map(duration)).toEqual([q / 2, q / 2, q, q, q]);
  });

  it('writes simultaneous equal-length notes as one chord and preserves their ids', () => {
    const xml = toMusicXml(project, [
      region([note('n1', 0, PPQ, 60), note('n2', 0, PPQ, 64), note('n3', 0, PPQ, 67)]),
    ]);
    const pitched = notesIn(xml).filter((n) => n.includes('<pitch>'));
    expect(pitched.map((n) => n.includes('<chord'))).toEqual([false, true, true]);
    for (const id of ['n1', 'n2', 'n3']) expect(pitched.join('')).toContain(`id="${id}"`);
  });

  it('ends an overlapping note when the next one begins', () => {
    const xml = toMusicXml(project, [
      region([note('late', PPQ / 2, PPQ / 2, 64), note('early', 0, 2 * PPQ)]),
    ]);
    const pitched = notesIn(xml).filter((n) => n.includes('<pitch>'));
    expect(pitched.map(duration)).toEqual([divisions(xml) / 2, divisions(xml) / 2]);
    expect(pitched[0]).toContain('id="early"');
    expect(pitched[1]).toContain('id="late"');
    expect(xml).not.toContain('<tied');
  });

  it.each([
    [PPQ / 3, 'eighth'],
    [PPQ / 6, '16th'],
  ] as const)('writes groups of three %i-tick notes as %s triplets', (length, type) => {
    const xml = toMusicXml(project, [
      region([note('n1', 0, length), note('n2', length, length), note('n3', 2 * length, length)]),
    ]);
    const pitched = notesIn(xml).filter((n) => n.includes('<pitch>'));
    expect(pitched).toHaveLength(3);
    for (const n of pitched) {
      expect(n).toContain(`<type>${type}</type>`);
      expect(n).toContain('<actual-notes>3</actual-notes>');
      expect(n).toContain('<normal-notes>2</normal-notes>');
      expect(duration(n)).toBe((length * divisions(xml)) / PPQ);
    }
  });

  it('gives each region a staff and aligns their starts to the project meter', () => {
    const threeFour = { ...project, meter: { ...project.meter, numerator: 3 }, tempoBpm: 114 };
    const upper = { ...region([note('high', 0, PPQ, 84)], 3 * PPQ), start: 3 * PPQ };
    const lower = {
      ...region([note('low', 0, PPQ, 36)], 2 * PPQ),
      id: 'r2',
      start: 4 * PPQ,
    };
    const xml = toMusicXml(threeFour, [upper, lower]);
    const parts = xml.match(/<part\s[^>]*>[\s\S]*?<\/part>/g) ?? [];
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/<measure\b[^>]*number="2"/);
    expect(parts[0]).toContain('<beats>3</beats>');
    expect(parts[0]).toContain('<sign>G</sign>');
    expect(parts[1]).toContain('<sign>F</sign>');
    expect(xml).toMatch(/<per-minute>114<\/per-minute>|tempo="114"/);
    const bass = notesIn(parts[1]!);
    expect(bass[0]).toContain('<rest');
    expect(duration(bass[0]!)).toBe(divisions(xml));
    expect(bass[1]).toContain('id="low"');
  });

  it('honors explicit spelling, falls back to sharps and resets accidentals each bar', () => {
    const xml = toMusicXml(project, [
      region(
        [
          { ...note('n1', 0, PPQ, 61), spelling: 'Db4' },
          note('n2', PPQ, PPQ, 61),
          note('n3', 2 * PPQ, PPQ, 61),
          note('n4', bar, PPQ, 61),
          note('n5', bar + PPQ, PPQ, 60),
        ],
        bar * 2,
      ),
    ]);
    const pitched = notesIn(xml).filter((n) => n.includes('<pitch>'));
    expect(pitched[0]).toContain('<step>D</step>');
    expect(pitched[0]).toContain('<alter>-1</alter>');
    expect(pitched[1]).toContain('<step>C</step>');
    expect(pitched.map((n) => /<accidental\b[^>]*>([^<]+)<\/accidental>/.exec(n)?.[1])).toEqual([
      'flat',
      'sharp',
      undefined,
      'sharp',
      'natural',
    ]);
  });
});

describe('Verovio engraving', () => {
  let renderer: VerovioToolkit;

  beforeAll(async () => {
    renderer = new VerovioToolkit(await createVerovioModule());
    renderer.setOptions({ inputFrom: 'xml', breaks: 'none' });
  });

  afterAll(() => renderer.destroy());

  it.each([
    {
      type: '32nd',
      triplet: 320,
      positions: [
        [0, 1],
        [1, 3],
        [2, 3],
        [1, 1],
      ],
    },
    {
      type: '64th',
      triplet: 160,
      positions: [
        [0, 1],
        [1, 6],
        [1, 3],
        [1, 2],
      ],
    },
  ])(
    'keeps attacks on the triplet grid after a $type-triplet rest',
    ({ type, triplet, positions }) => {
      const xml = toMusicXml(project, [
        region([
          note('n1', 0, (3 * triplet) / 4),
          note('n2', triplet, triplet),
          note('n3', 2 * triplet, triplet),
          note('n4', 3 * triplet, 3 * triplet),
        ]),
      ]);
      expect(renderer.loadData(xml)).toBeTruthy();
      const attacks = renderer
        .renderToTimemap({ useFractions: true })
        .filter((entry) => entry.on?.length)
        .map((entry) => [entry.on, entry.qfrac]);
      expect(attacks).toEqual(positions.map((position, index) => [[`n${index + 1}`], position]));
      const rest = notesIn(xml).find(
        (n) => n.includes('<rest') && duration(n) === (triplet * divisions(xml)) / (4 * PPQ),
      );
      expect(rest).toContain(`<type>${type}</type>`);
      expect(rest).toContain('<actual-notes>3</actual-notes>');
      expect(rest).toContain('<normal-notes>2</normal-notes>');
    },
  );

  it('keeps a complete on-beat triplet together after a partial group', () => {
    const notes = [
      note('n1', 0, 160),
      note('n2', 160, 480),
      note('n3', 640, 320),
      note('n4', 960, 320),
      note('n5', 1280, 320),
      note('n6', 1600, 320),
    ];
    expect(renderer.loadData(toMusicXml(project, [region(notes)]))).toBeTruthy();
    const tuplets = renderer.getMEI().match(/<tuplet\b[\s\S]*?<\/tuplet>/g) ?? [];
    expect(
      tuplets.map((group) => [...group.matchAll(/xml:id="(n[1-6])"/g)].map((match) => match[1])),
    ).toEqual([['n1'], ['n3'], ['n4', 'n5', 'n6']]);
  });

  it.each([
    { group: 'mixed eighth and sixteenth triplets', lengths: [320, 160, 160, 320], groups: 1 },
    { group: 'eighth quintuplets across a beat', lengths: [384, 384, 384, 384, 384], groups: 1 },
    {
      group: 'two consecutive sixteenth triplets',
      lengths: [160, 160, 160, 160, 160, 160],
      groups: 2,
    },
  ])('engraves $group using $groups tuplet groups', ({ lengths, groups }) => {
    let start = 0;
    const notes = lengths.map((length, index) => {
      const attack = note(`n${index + 1}`, start, length);
      start += length;
      return attack;
    });
    expect(renderer.loadData(toMusicXml(project, [region(notes)]))).toBeTruthy();
    const svg = renderer.renderToSVG(1);
    expect(svg.match(/class="tuplet"/g) ?? []).toHaveLength(groups);
    for (const n of notes) expect(svg).toContain(`id="${n.id}"`);
  });
});
