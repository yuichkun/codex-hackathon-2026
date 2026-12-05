// Played notes can sound entirely outside a region. The grid must still show both their
// sounding spans and the original written positions on one timeline.
import { describe, expect, it } from 'vite-plus/test';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { demoProject } from '../../../core/fixtures.ts';
import { emptySession, type Note, type NoteRegion } from '../../../core/schema.ts';
import PianoRollView from '../PianoRollView.vue';
import { pianoRollRange } from './timeRange.ts';

const early: Note = {
  id: 'n1',
  pitch: 60,
  start: 0,
  length: 120,
  velocity: 80,
  startOffset: -480,
  lengthOffset: 0,
};
const late: Note = { ...early, id: 'n2', start: 840, startOffset: 360, lengthOffset: 120 };
const region: NoteRegion = {
  id: 'r1',
  kind: 'notes',
  start: 2400,
  length: 960,
  mute: false,
  notes: [early, late],
  controllers: [],
  source: { kind: 'manual' },
};

describe('piano roll time range', () => {
  it('includes the full played pickup and tail, measured from the region origin', () => {
    expect(pianoRollRange(region, 'played')).toEqual({ start: -480, end: 1440 });
  });

  it('keeps the opposite region edge when only one side has notes outside', () => {
    expect(pianoRollRange({ ...region, notes: [early] }, 'played')).toEqual({
      start: -480,
      end: 960,
    });
    expect(pianoRollRange({ ...region, notes: [late] }, 'played')).toEqual({ start: 0, end: 1440 });
  });

  it('uses the region bounds for written timing, empty regions and contained notes', () => {
    const bounds = { start: 0, end: 960 };
    expect(pianoRollRange(region, 'written')).toEqual(bounds);
    expect(pianoRollRange({ ...region, notes: [] }, 'played')).toEqual(bounds);
    const middle = { ...late, start: 400, startOffset: -60 };
    expect(pianoRollRange({ ...region, notes: [middle] }, 'played')).toEqual(bounds);
  });

  it('renders both played note boxes and their written marks inside the grid', async () => {
    const html = await renderToString(
      createSSRApp({
        render: () => h(PianoRollView, { project: demoProject, region, session: emptySession() }),
      }),
    );
    const tags = html.match(/<[^>]+>/g) ?? [];
    const tagFor = (attribute: string) => tags.find((tag) => tag.includes(attribute));
    const pickup = tagFor('data-note-id="n1"');
    const tail = tagFor('data-note-id="n2"');
    expect(pickup).toContain('left:0%');
    expect(pickup).toContain('width:6.25%');
    expect(tail).toContain('left:87.5%');
    expect(tail).toContain('width:12.5%');
    expect(tagFor('data-written-id="n1"')).toContain('left:25%');
    expect(tagFor('data-written-id="n2"')).toContain('left:68.75%');
  });
});
