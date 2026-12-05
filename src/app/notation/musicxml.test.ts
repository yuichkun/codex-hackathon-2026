// Exercise the written score independently of how the same notes are performed.
import { describe, expect, it } from 'vite-plus/test';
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
