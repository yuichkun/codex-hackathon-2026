// Build the panel transcript from ordered host events and the user's local input.
// A request can contain several complete replies, each with its own streamed draft.
import type { AiEvent } from '../../host/api.ts';

type HumanInput = { id: string; kind: 'human'; text: string };
export type AiInputEvent = AiEvent | HumanInput;

type Reply = { key: string; id: string; kind: 'ai'; text: string; partial: boolean };
export type AiItem =
  | Reply
  | ((HumanInput | Extract<AiEvent, { kind: 'activity' | 'tool' | 'done' }>) & { key: string });

export function toAiItems(events: readonly AiInputEvent[]): AiItem[] {
  const items: AiItem[] = [];
  const drafts = new Map<string, Reply>();
  for (const event of events) {
    const { id, kind } = event;
    const key = `${id}:${items.length}`;
    switch (kind) {
      case 'started':
        break;
      case 'delta':
      case 'message': {
        if (kind === 'delta' && event.text === '') break;
        let reply = drafts.get(id);
        if (!reply) {
          reply = { key, id, kind: 'ai', text: '', partial: true };
          items.push(reply);
          drafts.set(id, reply);
        }
        if (kind === 'delta') {
          reply.text += event.text;
        } else {
          reply.text = event.text;
          reply.partial = false;
          drafts.delete(id);
        }
        break;
      }
      // Steering keeps the request ID but starts a new exchange. Preserve the
      // text already shown before the user's direction as its own reply.
      case 'human':
      case 'done': {
        const draft = drafts.get(id);
        if (draft) draft.partial = false;
        drafts.delete(id);
        items.push({ ...event, key });
        break;
      }
      case 'activity':
      case 'tool':
        items.push({ ...event, key });
        break;
    }
  }
  return items;
}
