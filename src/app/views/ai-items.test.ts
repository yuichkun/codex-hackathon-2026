// Exercise the transcript as it will be rebuilt after each host or input event.
import { describe, expect, it } from 'vite-plus/test';
import { toAiItems, type AiInputEvent } from './ai-items.ts';

describe('toAiItems', () => {
  it('starts with no rows until there is something to display', () => {
    expect(toAiItems([])).toEqual([]);
    expect(
      toAiItems([
        { id: 'a', kind: 'started' },
        { id: 'a', kind: 'delta', text: '' },
      ]),
    ).toEqual([]);
  });

  it('replaces the streamed draft in place and leaves earlier renders untouched', () => {
    const events: AiInputEvent[] = [
      { id: 'a', kind: 'human', text: 'Write a bass line' },
      { id: 'a', kind: 'started' },
      { id: 'a', kind: 'delta', text: 'Adding' },
      { id: 'a', kind: 'activity', text: 'Editing the bass track' },
      { id: 'a', kind: 'delta', text: ' bass' },
    ];
    const partial = toAiItems(events);
    const full = toAiItems([
      ...events,
      { id: 'a', kind: 'message', text: 'Added bass.' },
      { id: 'a', kind: 'delta', text: 'Now adjusting' },
      { id: 'a', kind: 'message', text: 'Shortened the notes.' },
    ]);
    expect(partial[1]).toMatchObject({ kind: 'ai', text: 'Adding bass', partial: true });
    expect(full).toMatchObject([
      { kind: 'human', text: 'Write a bass line' },
      { kind: 'ai', key: partial[1]?.key, text: 'Added bass.', partial: false },
      { kind: 'activity', text: 'Editing the bass track' },
      { kind: 'ai', text: 'Shortened the notes.', partial: false },
    ]);
    expect(new Set(full.map((item) => item.key)).size).toBe(full.length);
  });

  it('preserves a streamed reply before a steer and places the acknowledgement after it', () => {
    const events: AiInputEvent[] = [
      { id: 'a', kind: 'delta', text: 'The pulse starts sparse' },
      { id: 'a', kind: 'human', text: 'Change the ending' },
      { id: 'a', kind: 'activity', text: 'Reading your additional direction' },
      { id: 'a', kind: 'message', text: 'I received your direction for the pulse track.' },
    ];
    expect(toAiItems(events)).toMatchObject([
      { kind: 'ai', text: 'The pulse starts sparse', partial: false },
      { kind: 'human', text: 'Change the ending' },
      { kind: 'activity', text: 'Reading your additional direction' },
      { kind: 'ai', text: 'I received your direction for the pulse track.', partial: false },
    ]);
  });

  it('keeps drafts isolated across requests and ends an interrupted stream', () => {
    expect(
      toAiItems([
        { id: 'a', kind: 'delta', text: 'First' },
        { id: 'b', kind: 'delta', text: 'Second' },
        { id: 'a', kind: 'done', status: 'interrupted' },
        { id: 'b', kind: 'delta', text: ' draft' },
      ]),
    ).toMatchObject([
      { id: 'a', kind: 'ai', text: 'First', partial: false },
      { id: 'b', kind: 'ai', text: 'Second draft', partial: true },
      { id: 'a', kind: 'done', status: 'interrupted' },
    ]);
  });

  it('preserves standalone replies, tool outcomes and the reason a request ended', () => {
    const events = [
      { id: 'a', kind: 'message', text: 'I will check the project.' },
      { id: 'a', kind: 'tool', name: 'read', ok: true, summary: '1 track' },
      { id: 'a', kind: 'tool', name: 'edit', ok: false, summary: 'No selection' },
      { id: 'a', kind: 'done', status: 'failed', error: 'Could not edit' },
      { id: 'b', kind: 'done', status: 'completed' },
    ] as const;
    expect(toAiItems(events)).toMatchObject([
      { kind: 'ai', text: events[0].text, partial: false },
      ...events.slice(1),
    ]);
  });
});
