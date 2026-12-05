// Converts Codex app-server notifications into progress for a musician's request.
// Only turn/completed ends the request, including after a retryable error.
import type { AiEvent } from '../api.ts';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toAiEvent(
  id: string,
  method: string,
  params: Record<string, unknown>,
): AiEvent | undefined {
  const { item, turn } = params;
  switch (method) {
    case 'item/agentMessage/delta':
      if (typeof params.delta === 'string') return { id, kind: 'delta', text: params.delta };
      break;
    case 'item/completed':
      if (isObject(item) && item.type === 'agentMessage' && typeof item.text === 'string') {
        return { id, kind: 'message', text: item.text };
      }
      break;
    case 'item/started':
      if (!isObject(item)) break;
      switch (item.type) {
        case 'reasoning':
          return { id, kind: 'activity', text: 'Thinking' };
        case 'plan':
          return { id, kind: 'activity', text: 'Planning' };
        case 'commandExecution':
          return { id, kind: 'activity', text: 'Running a command' };
        case 'fileChange':
          return { id, kind: 'activity', text: 'Editing files' };
        case 'dynamicToolCall':
          if (typeof item.tool === 'string') return { id, kind: 'activity', text: item.tool };
      }
      break;
    case 'error':
      if (params.willRetry === true) return { id, kind: 'activity', text: 'Retrying' };
      break;
    case 'turn/completed':
      if (!isObject(turn)) break;
      if (turn.status === 'completed') return { id, kind: 'done', status: 'completed' };
      if (turn.status === 'interrupted' || turn.status === 'failed') {
        const done: AiEvent = { id, kind: 'done', status: turn.status };
        if (isObject(turn.error) && typeof turn.error.message === 'string') {
          return { ...done, error: turn.error.message };
        }
        return done;
      }
  }
}
