// Connects the conversation panel to the host and runs its music tools on the live editor.
// A turn keeps its ID across user directions and remains busy until the host reports completion.
import { computed, ref, shallowReactive, shallowRef } from 'vue';
import { toAiItems, type AiInputEvent } from '../app/views/ai-items.ts';
import type { AiStatus, HostAi } from '../host/api.ts';
import { describeContext } from './describe.ts';
import { createToolHandlers, type ToolDependencies } from './handlers.ts';
import type { RunTool } from './tools.ts';
import { tryVoiceStart, tryVoiceSteer, type VoiceDelivery } from './voice.ts';

// HostAi serves tools for the lifetime of the page. Keep one listener across editor remounts.
const handlers = new WeakMap<HostAi, RunTool | null>();

function attachTools(ai: HostAi, deps: ToolDependencies) {
  const run = createToolHandlers(deps);
  const firstEditor = !handlers.has(ai);
  handlers.set(ai, run);
  if (firstEditor) {
    ai.serveTools(async (call) => {
      const current = handlers.get(ai);
      return current ? current(call) : { ok: false, text: 'The project editor is closed.' };
    });
  }
  return () => {
    if (handlers.get(ai) === run) handlers.set(ai, null);
  };
}

export function createAiSession(ai: HostAi | null, deps: ToolDependencies) {
  const status = shallowRef<AiStatus | null>(ai ? { state: 'starting' } : null);
  const events = shallowReactive<AiInputEvent[]>([]);
  const items = computed(() => toAiItems(events));
  const active = ref<string | null>(null);
  const busy = computed(() => active.value !== null);
  const cleanup: (() => void)[] = [];
  let disposed = false;

  if (ai) {
    let receivedStatus = false;
    cleanup.push(
      attachTools(ai, deps),
      ai.onStatus((next) => {
        receivedStatus = true;
        status.value = next;
      }),
      ai.onEvent((event) => {
        if (event.id !== active.value) return;
        events.push(event);
        if (event.kind === 'done') active.value = null;
      }),
    );
    // An event received while IPC reads the initial status is newer than the snapshot.
    void ai.status().then(
      (initial) => {
        if (!disposed && !receivedStatus) status.value = initial;
      },
      (error: unknown) => {
        if (!disposed && !receivedStatus) {
          status.value = {
            state: 'error',
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      },
    );
  }

  function prepareTurn(text: string) {
    const id = crypto.randomUUID();
    const { store } = deps;
    const context = describeContext(store.project, store.session);
    active.value = id;
    return { id, text, context };
  }

  function send(input: string) {
    const text = input.trim();
    if (disposed || !ai || status.value?.state !== 'ready' || busy.value || !text) return;
    const request = prepareTurn(text);
    events.push({ id: request.id, kind: 'human', text });
    ai.send(request);
  }

  async function sendVoice(input: string): Promise<VoiceDelivery> {
    const text = input.trim();
    if (disposed || !ai || !text || status.value?.state !== 'ready') return { status: 'not-sent' };
    // A done event, or a new turn, may arrive while the host checks the original turn.
    const position = events.length;
    let id = active.value;
    const starting = id === null;
    let receipt: VoiceDelivery['status'];
    try {
      if (id === null) {
        const request = prepareTurn(text);
        id = request.id;
        receipt = await tryVoiceStart(ai, request);
      } else {
        receipt = await tryVoiceSteer(ai, id, text);
      }
    } catch {
      receipt = 'unknown';
    }
    if (receipt === 'accepted' && id && !disposed) {
      events.splice(position, 0, { id, kind: 'human', text });
      return { status: 'accepted', id };
    }
    if (starting && active.value === id) active.value = null;
    return { status: receipt === 'accepted' ? 'unknown' : receipt };
  }

  function steer(input: string) {
    const text = input.trim();
    const id = active.value;
    if (disposed || !ai || !id || !text || status.value?.state !== 'ready') return;
    events.push({ id, kind: 'human', text });
    ai.steer(id, text);
  }

  function stop() {
    if (active.value) ai?.stop(active.value);
  }

  function setModel(id: string) {
    if (disposed || !ai || busy.value) return;
    ai.setModel(id);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    stop();
    active.value = null;
    for (const detach of cleanup) detach();
  }

  return { status, items, busy, send, sendVoice, steer, stop, setModel, dispose };
}
