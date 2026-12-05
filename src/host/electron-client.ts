// Page side of the Mac app's host: turns the preload bridge into a HostApi (api.ts).
// It only passes things along. What each channel does on the Node side is in the file of that
// area (engine-process.ts, storage.ts, skills-build.ts, ai-bridge.ts), and the shapes are api.ts.
//
// Conventions of the channels, for the Node side to follow:
//   CHANNELS.storage / skills / ai   ipcMain.handle(channel, (event, method, ...args) => result)
//   CHANNELS.engineCommand           ipcMain.on(channel, (event, command) => …)
//   CHANNELS.aiToolResult            ipcMain.on(channel, (event, { callId, result }) => …)
//   host → page                      window.webContents.send(channel, payload)
import type { ToolCall, ToolResult } from '../ai/tools.ts';
import type { EngineCommand, EngineConnection, EngineEvent } from '../engine/protocol.ts';
import {
  CHANNELS,
  type AiEvent,
  type AiStatus,
  type BuiltSkill,
  type HostAi,
  type HostApi,
  type HostBridge,
  type HostSkills,
  type HostStorage,
} from './api.ts';

function engine(bridge: HostBridge): EngineConnection {
  const listeners = new Set<(event: EngineEvent) => void>();
  bridge.on(CHANNELS.engineEvent, (event) => {
    for (const listener of listeners) listener(event as EngineEvent);
  });
  return {
    kind: 'native',
    send(command: EngineCommand) {
      bridge.send(CHANNELS.engineCommand, command);
    },
    request(command) {
      return new Promise((resolve, reject) => {
        const off = this.on((event) => {
          if (!('re' in event) || event.re !== command.id) return;
          off();
          if (event.ev === 'error') reject(new Error(event.message));
          else resolve(event as never);
        });
        this.send(command);
      });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function storage(bridge: HostBridge): HostStorage {
  const call = (method: keyof HostStorage, ...args: unknown[]) =>
    bridge.invoke(CHANNELS.storage, method, ...args);
  return {
    listProjects: () => call('listProjects') as ReturnType<HostStorage['listProjects']>,
    loadProject: (name) => call('loadProject', name) as ReturnType<HostStorage['loadProject']>,
    saveProject: (name, project) => call('saveProject', name, project) as Promise<void>,
    importAudio: (project, file) =>
      call('importAudio', project, file) as ReturnType<HostStorage['importAudio']>,
    pathOf: (project, file) => call('pathOf', project, file) as Promise<string>,
  };
}

function skills(bridge: HostBridge): HostSkills {
  return {
    list: () => bridge.invoke(CHANNELS.skills, 'list') as Promise<BuiltSkill[]>,
    libraryPath: () => bridge.invoke(CHANNELS.skills, 'libraryPath') as Promise<string>,
    onChange: (listener) =>
      bridge.on(CHANNELS.skillChanged, (skill) => listener(skill as BuiltSkill)),
  };
}

function ai(bridge: HostBridge): HostAi {
  return {
    status: () => bridge.invoke(CHANNELS.ai, 'status') as Promise<AiStatus>,
    onStatus: (listener) => bridge.on(CHANNELS.aiStatus, (status) => listener(status as AiStatus)),
    send: (request) => void bridge.invoke(CHANNELS.ai, 'send', request),
    steer: (id, text) => void bridge.invoke(CHANNELS.ai, 'steer', id, text),
    stop: (id) => void bridge.invoke(CHANNELS.ai, 'stop', id),
    onEvent: (listener) => bridge.on(CHANNELS.aiEvent, (event) => listener(event as AiEvent)),
    serveTools(run) {
      bridge.on(CHANNELS.aiToolCall, (payload) => {
        const { callId, call } = payload as { callId: string; call: ToolCall };
        const answer = (result: ToolResult) =>
          bridge.send(CHANNELS.aiToolResult, { callId, result });
        run(call).then(answer, (error: unknown) =>
          answer({ ok: false, text: error instanceof Error ? error.message : String(error) }),
        );
      });
    },
  };
}

export function createElectronHost(bridge: HostBridge): HostApi {
  return {
    kind: 'electron',
    engine: engine(bridge),
    storage: storage(bridge),
    skills: skills(bridge),
    ai: ai(bridge),
  };
}
