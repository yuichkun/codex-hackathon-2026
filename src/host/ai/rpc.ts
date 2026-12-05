// Exchanges one JSON-RPC message per line on the Codex app-server's stdio.
// Each process owns its request IDs and pending replies, including during shutdown.
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';

type Fields = Record<string, unknown>;
type Pending = {
  resolve: (result: Fields) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

export class Rpc {
  private child: ChildProcessWithoutNullStreams;
  private onNotification: (method: string, params: Fields) => void;
  private onRequest: (method: string, params: Fields) => Promise<unknown>;
  private onClose: (error: Error) => void;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private closed?: Error;

  constructor(
    child: ChildProcessWithoutNullStreams,
    onNotification: (method: string, params: Fields) => void,
    onRequest: (method: string, params: Fields) => Promise<unknown>,
    onClose: (error: Error) => void,
  ) {
    this.child = child;
    this.onNotification = onNotification;
    this.onRequest = onRequest;
    this.onClose = onClose;

    const fail = (error: Error) => this.finish(error);
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stderr.on('error', fail);
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('error', fail);
    lines.on('line', (line) => {
      if (!this.closed && line.trim()) {
        try {
          this.receive(JSON.parse(line));
        } catch (error) {
          fail(asError(error));
        }
      }
    });
    lines.on('close', () => fail(new Error('Codex app-server closed its output.')));
    child.once('close', (code, signal) =>
      fail(new Error(`Codex app-server exited (${signal ?? code}).`)),
    );
  }

  request(method: string, params: unknown): Promise<Fields> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.finish(new Error(`Codex app-server timed out waiting for ${method}.`));
      }, 60_000);
      this.pending.set(id, { resolve, reject, timeout });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) throw this.closed;
    this.write({ method, params });
  }

  close(error = new Error('Codex app-server connection closed.')): void {
    this.finish(error);
  }

  private write(message: Fields): void {
    if (this.closed) return;
    try {
      this.child.stdin.write(JSON.stringify(message) + '\n', (error) => {
        if (error) this.finish(error);
      });
    } catch (error) {
      this.finish(asError(error));
    }
  }

  private receive(message: unknown): void {
    if (!isObject(message)) throw new Error('Invalid Codex app-server message.');
    const { id, method, params = {} } = message;
    if (typeof method === 'string') {
      if (typeof id === 'number' || typeof id === 'string') {
        if (isObject(params)) void this.answer(id, method, params);
        else this.write({ id, error: { code: -32602, message: 'Expected object parameters.' } });
      } else if (isObject(params)) this.onNotification(method, params);
      return;
    }

    if (typeof id !== 'number') return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timeout);
    if (isObject(message.error)) {
      pending.reject(
        Object.assign(new Error(String(message.error.message ?? 'Codex app-server RPC error.')), {
          code: message.error.code,
        }),
      );
    } else if (isObject(message.result)) {
      pending.resolve(message.result);
    } else {
      pending.reject(new Error('Invalid Codex app-server result.'));
    }
  }

  private async answer(id: string | number, method: string, params: Fields): Promise<void> {
    try {
      const result = await this.onRequest(method, params);
      this.write({ id, result: result ?? {} });
    } catch (error) {
      this.write({ id, error: { code: -32603, message: asError(error).message } });
    }
  }

  private finish(error: Error): void {
    if (this.closed) return;
    this.closed = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill();
    this.onClose(error);
  }
}
