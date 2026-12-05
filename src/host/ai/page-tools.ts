// Routes live project tools to the renderer that owns the project. Each page reply
// completes one call; pending calls also settle when the server or its turn stops.
import { randomUUID } from 'node:crypto';
import type { IpcMainEvent, WebContents } from 'electron';
import { TOOLS, type ToolResult } from '../../ai/tools.ts';
import { CHANNELS } from '../api.ts';
import type { HostContext } from '../context.ts';

interface PendingCall {
  page: WebContents;
  finish: (result: ToolResult) => void;
}

const failure = (text: string): ToolResult => ({ ok: false, text });

export class PageTools {
  private context: HostContext;
  private pending = new Map<string, PendingCall>();
  private disposed = false;

  constructor(context: HostContext) {
    this.context = context;
    context.ipcMain.on(CHANNELS.aiToolResult, this.receive);
  }

  private receive = (event: IpcMainEvent, payload: unknown): void => {
    if (!payload || typeof payload !== 'object' || !('callId' in payload)) return;
    if (typeof payload.callId !== 'string') return;
    const call = this.pending.get(payload.callId);
    if (!call || event.sender !== call.page) return;

    const result = 'result' in payload ? payload.result : null;
    if (
      result &&
      typeof result === 'object' &&
      'ok' in result &&
      typeof result.ok === 'boolean' &&
      'text' in result &&
      typeof result.text === 'string'
    ) {
      call.finish({ ok: result.ok, text: result.text });
    } else {
      call.finish(failure('The page returned an invalid tool result.'));
    }
  };

  async run(name: string, input: unknown): Promise<ToolResult> {
    if (!TOOLS.some((tool) => tool.name === name)) return failure(`Unknown project tool: ${name}`);
    const page = this.context.window()?.webContents;
    if (!page || this.disposed) return failure('The project window is unavailable.');
    const callId = randomUUID();

    return new Promise((resolve) => {
      const finish = (result: ToolResult) => {
        clearTimeout(timer);
        this.pending.delete(callId);
        resolve(result);
      };
      const timer = setTimeout(() => finish(failure('The page tool timed out.')), 30_000);
      this.pending.set(callId, { page, finish });
      try {
        page.send(CHANNELS.aiToolCall, { callId, call: { name, input, agent: 'codex' } });
      } catch {
        finish(failure('The project window could not receive the tool call.'));
      }
    });
  }

  cancel(): void {
    for (const call of this.pending.values()) call.finish(failure('The tool call was canceled.'));
  }

  dispose(): void {
    this.disposed = true;
    this.context.ipcMain.removeListener(CHANNELS.aiToolResult, this.receive);
    this.cancel();
  }
}

/** Server requests outside the music tools must also receive a JSON-RPC response. */
export function answerOtherRequest(method: string): unknown {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' };
    case 'execCommandApproval':
    case 'applyPatchApproval':
      return { decision: 'abort' };
    case 'item/permissions/requestApproval':
      return { permissions: {}, scope: 'turn' };
    case 'item/tool/requestUserInput':
      return { answers: {} };
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null };
    default:
      throw new Error(`Unsupported Codex request: ${method}`);
  }
}
