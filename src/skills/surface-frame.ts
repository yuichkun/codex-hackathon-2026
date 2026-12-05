// Connect one isolated custom surface to its parent through its private message port.
// The frame can propose control edits or an audition; the parent owns both.
import type { ControlValue } from '../core/schema.ts';
import type { SkillContext, SkillOutput } from './kit.ts';

type Values = Record<string, ControlValue>;

interface SurfaceHandlers {
  values(patch: Values, options: { live: boolean }): void;
  audition(output: SkillOutput | null): void;
  preview(patch: Values): Promise<SkillOutput>;
  error(message: string): void;
  ready(): void;
}

function record(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

// Iterate by value so a sparse array cannot slip through validation as a dense list.
function list(value: unknown, accept: (entry: unknown) => boolean): boolean {
  if (!Array.isArray(value)) return false;
  for (const entry of value) if (!accept(entry)) return false;
  return true;
}

function controlValue(value: unknown): boolean {
  return (
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    Number.isFinite(value) ||
    list(value, Number.isFinite) ||
    list(value, (row) => list(row, (step) => typeof step === 'boolean'))
  );
}

function values(value: unknown): value is Values {
  return record(value) && Object.values(value).every(controlValue);
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function note(value: unknown): boolean {
  return (
    record(value) &&
    integer(value.pitch, 0, 127) &&
    integer(value.start, 0) &&
    integer(value.length, 1) &&
    (value.velocity === undefined || integer(value.velocity, 1, 127)) &&
    (value.startOffset === undefined || Number.isSafeInteger(value.startOffset)) &&
    (value.lengthOffset === undefined || Number.isSafeInteger(value.lengthOffset)) &&
    (value.spelling === undefined || typeof value.spelling === 'string')
  );
}

function controller(value: unknown): boolean {
  return (
    record(value) &&
    integer(value.at, 0) &&
    integer(value.controller, 0, 127) &&
    integer(value.value, 0, 127)
  );
}

function skillOutput(value: unknown): value is SkillOutput {
  return (
    record(value) &&
    list(value.notes, note) &&
    (value.controllers === undefined || list(value.controllers, controller)) &&
    (value.note === undefined || typeof value.note === 'string')
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createSurfaceBridge(port: MessagePort, handlers: SurfaceHandlers) {
  let disposed = false;
  let auditioning = false;
  let editing = false;
  let unansweredPings = 0;

  function send(message: Record<string, unknown>) {
    // Vue may wrap nested values in reactive proxies. State and outputs are JSON by contract.
    if (!disposed) port.postMessage(JSON.parse(JSON.stringify(message)));
  }

  function finish() {
    if (editing) {
      editing = false;
      handlers.values({}, { live: false });
    }
    if (auditioning) {
      auditioning = false;
      handlers.audition(null);
    }
  }

  async function preview(id: number, patch: Values) {
    try {
      const output = await handlers.preview(patch);
      if (!skillOutput(output)) throw new Error('Invalid preview output.');
      send({ type: 'previewResult', id, output });
    } catch (error) {
      send({ type: 'previewError', id, message: errorText(error) });
    }
  }

  port.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (disposed) return;
    try {
      if (record(data)) {
        switch (data.type) {
          case 'pong':
            unansweredPings = 0;
            return;
          case 'ready':
            handlers.ready();
            return;
          case 'error':
            if (typeof data.message !== 'string') break;
            finish();
            handlers.error(data.message);
            return;
          case 'set':
            if (!values(data.patch) || typeof data.live !== 'boolean') break;
            editing = data.live;
            handlers.values(data.patch, { live: editing });
            return;
          case 'commit':
            if (editing) {
              editing = false;
              handlers.values({}, { live: false });
            }
            return;
          case 'preview':
            if (typeof data.id !== 'number' || !integer(data.id, 0)) break;
            if (!values(data.patch)) {
              send({
                type: 'previewError',
                id: data.id,
                message: 'Invalid preview control values.',
              });
              return;
            }
            void preview(data.id, data.patch);
            return;
          case 'audition':
            if (data.output !== null && !skillOutput(data.output)) break;
            auditioning = data.output !== null;
            handlers.audition(data.output);
            return;
        }
      }
      handlers.error('Invalid surface message.');
    } catch (error) {
      handlers.error(errorText(error));
    }
  };
  port.onmessageerror = () => handlers.error('Could not read the surface message.');
  port.start();

  return {
    ping(): boolean {
      if (disposed || unansweredPings >= 3) return false;
      send({ type: 'ping' });
      unansweredPings++;
      return true;
    },
    resetHeartbeat() {
      unansweredPings = 0;
    },
    update(values: Values, context: SkillContext, size: { width: number; height: number }) {
      send({ type: 'state', values, context, size });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      port.onmessage = null;
      port.onmessageerror = null;
      port.close();
      finish();
    },
  };
}
