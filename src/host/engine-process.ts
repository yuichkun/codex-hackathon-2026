// Run the native audio engine and relay its newline-delimited protocol over loopback.
// Keep the process lifetime and TCP stream independent of the Electron window.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import type { EngineCommand, EngineEvent } from '../engine/protocol.ts';
import { CHANNELS } from './api.ts';
import type { HostContext } from './context.ts';

const host = '127.0.0.1';

async function availablePort(): Promise<number> {
  const server = createServer();
  server.listen(0, host);
  await once(server, 'listening');
  const address = server.address();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (!address || typeof address === 'string') throw new Error('No local TCP port available');
  return address.port;
}

async function connect(port: number, signal: AbortSignal): Promise<Socket> {
  const deadline = Date.now() + 5000;
  while (!signal.aborted) {
    const socket = createConnection({ host, port, signal });
    try {
      await once(socket, 'connect');
      return socket;
    } catch (error) {
      socket.destroy();
      if (Date.now() >= deadline) throw error;
      await delay(50, undefined, { signal });
    }
  }
  throw new Error('Engine stopped before connecting');
}

function readEvents(socket: Socket, emit: (event: EngineEvent) => void): void {
  socket.setEncoding('utf8');
  let partial = '';
  socket.on('data', (chunk: string) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let event: EngineEvent;
      try {
        event = JSON.parse(line) as EngineEvent;
        if (!event || typeof event.ev !== 'string') throw new Error('Missing event name');
      } catch {
        emit({ ev: 'error', message: 'Invalid event from the native engine' });
        continue;
      }
      emit(event);
    }
  });
}

export function startEngine(binary: string, emit: (event: EngineEvent) => void) {
  const lifetime = new AbortController();
  let socket: Socket | undefined;
  let ready: Extract<EngineEvent, { ev: 'ready' }> | undefined;
  let stopChild: (() => void) | undefined;
  let unavailable: string | undefined;
  let lastPlan: Extract<EngineCommand, { cmd: 'setPlan' }> | undefined;
  let queue: EngineCommand[] = [];
  const awaitingReply = new Set<number>();

  function write(connection: Socket, command: EngineCommand): void {
    connection.write(JSON.stringify(command) + '\n');
    if (command.cmd === 'setPlan') lastPlan = command;
  }

  function rejectRequests(reason: string): void {
    // A request that failed before connecting must not run on the replacement engine.
    queue = queue.filter((command) => !('id' in command));
    const failed = [...awaitingReply];
    awaitingReply.clear();
    for (const re of failed) emit({ ev: 'error', re, message: reason });
  }

  async function run(): Promise<void> {
    let backoff = 150;
    while (!lifetime.signal.aborted) {
      try {
        await access(binary, constants.X_OK);
      } catch {
        unavailable = `Native engine is missing or not executable: ${binary}`;
        break;
      }
      const port = await availablePort();
      if (lifetime.signal.aborted) return;
      const child = spawn(binary, ['--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
      createInterface({ input: child.stdout }).on('line', (line) =>
        console.log('[engine stdout]', line),
      );
      createInterface({ input: child.stderr }).on('line', (line) =>
        console.error('[engine stderr]', line),
      );

      const attempt = new AbortController();
      let reason: string | undefined;
      const exited = new Promise<void>((resolve) => {
        // A plugin helper can inherit a log pipe. Only wait for the engine process itself.
        function finish(): void {
          attempt.abort();
          child.stdout.destroy();
          child.stderr.destroy();
          resolve();
        }
        child.on('error', (error) => {
          reason = error.message;
          if (!child.pid) finish();
        });
        child.once('exit', (code, signal) => {
          reason ??= `Native engine exited (${signal ?? code})`;
          finish();
        });
      });
      let killTimer: NodeJS.Timeout | undefined;
      stopChild = () => {
        if (killTimer) return;
        if (socket && !socket.destroyed) socket.end('{"cmd":"quit"}\n');
        else child.kill();
        killTimer = setTimeout(() => child.kill('SIGKILL'), 750);
      };
      try {
        const connection = await connect(port, attempt.signal);
        socket = connection;
        const disconnected = new Promise<void>((resolve) => {
          connection.once('close', () => resolve());
          connection.on('error', (error) => {
            reason ??= error.message;
          });
        });
        readEvents(connection, (event) => {
          if (event.ev === 'ready') ready = event;
          if ('re' in event && event.re !== undefined) awaitingReply.delete(event.re);
          emit(event);
        });
        if (!lifetime.signal.aborted) {
          if (lastPlan) write(connection, lastPlan);
          for (const command of queue.splice(0)) write(connection, command);
          backoff = 150;
        }
        await Promise.race([exited, disconnected]);
      } catch (error) {
        if (!attempt.signal.aborted) reason = `Cannot connect to native engine: ${String(error)}`;
      } finally {
        ready = undefined;
        socket?.destroy();
        socket = undefined;
        if (!attempt.signal.aborted) stopChild();
        await exited;
        clearTimeout(killTimer);
        stopChild = undefined;
      }
      if (lifetime.signal.aborted) return;
      const failure = reason ?? 'Native engine disconnected';
      if (!child.pid) {
        unavailable = failure;
        break;
      }
      rejectRequests(failure);
      emit({ ev: 'error', message: failure });
      await delay(backoff, undefined, { signal: lifetime.signal });
      backoff = Math.min(backoff * 2, 3000);
    }
  }

  const finished = run()
    .catch((error: unknown) => {
      unavailable = String(error);
    })
    .then(() => {
      if (!lifetime.signal.aborted && unavailable) emit({ ev: 'error', message: unavailable });
      rejectRequests(unavailable ?? 'Native engine stopped');
      queue.length = 0;
    });

  function close(): Promise<void> {
    lifetime.abort();
    stopChild?.();
    return finished;
  }

  return {
    close,
    get ready() {
      return ready;
    },
    send(command: EngineCommand): void {
      if (command.cmd === 'quit') {
        void close();
      } else if (unavailable || lifetime.signal.aborted) {
        if ('id' in command)
          emit({ ev: 'error', re: command.id, message: unavailable ?? 'Native engine stopped' });
      } else {
        if ('id' in command) awaitingReply.add(command.id);
        if (socket && !socket.destroyed) write(socket, command);
        else queue.push(command);
      }
    },
  };
}

// The bundled Electron main is CommonJS. Only this adapter needs Electron at runtime.
export function register(
  context: HostContext,
  app = (require('electron') as typeof import('electron')).app,
): void {
  const binary =
    process.env.ENGINE_BIN ??
    join(context.paths.repo, 'engine/dist/Engine.app/Contents/MacOS/Engine');
  // main registers us before creating the window. Hold startup events until the page is loaded.
  let pageReady = false;
  let pageVersionBase = 0;
  let highestPlanVersion = 0;
  const earlyEvents: EngineEvent[] = [];
  app.once('browser-window-created', (_event, window) => {
    window.webContents.on('did-finish-load', () => {
      if (pageReady) {
        // Each page numbers its plans from one, but the same engine keeps its previous version.
        pageVersionBase = highestPlanVersion;
        if (engine.ready) window.webContents.send(CHANNELS.engineEvent, engine.ready);
        return;
      }
      pageReady = true;
      for (const event of earlyEvents.splice(0))
        window.webContents.send(CHANNELS.engineEvent, event);
    });
  });
  const engine = startEngine(binary, (event) => {
    if (!pageReady) {
      earlyEvents.push(event);
      return;
    }
    const contents = context.window()?.webContents;
    // A new handshake during reload will be delivered when the new page finishes loading.
    if (event.ev === 'ready' && contents?.isLoadingMainFrame()) return;
    contents?.send(CHANNELS.engineEvent, event);
  });
  const onCommand = (_event: Electron.IpcMainEvent, command: EngineCommand) => {
    if (command.cmd === 'setPlan') {
      const version = pageVersionBase + command.plan.version;
      highestPlanVersion = Math.max(highestPlanVersion, version);
      engine.send({ ...command, plan: { ...command.plan, version } });
    } else {
      engine.send(command);
    }
  };
  context.ipcMain.on(CHANNELS.engineCommand, onCommand);
  app.once('before-quit', (event) => {
    event.preventDefault();
    context.ipcMain.removeListener(CHANNELS.engineCommand, onCommand);
    void engine.close().then(() => app.quit());
  });
}
