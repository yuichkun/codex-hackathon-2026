// Page side of the Mac app's host: turns the preload bridge into a HostApi (api.ts).
// The renderer also keeps audio it imported so the Web Audio engine can play those bytes.
// The Node side implements each channel; api.ts defines its shape.
//
// Conventions of the channels, for the Node side to follow:
//   CHANNELS.storage / skills / ai   ipcMain.handle(channel, (event, method, ...args) => result)
//   CHANNELS.engineCommand           ipcMain.on(channel, (event, command) => …)
//   CHANNELS.aiToolResult            ipcMain.on(channel, (event, { callId, result }) => …)
//   host → page                      window.webContents.send(channel, payload)
import type { ToolCall, ToolResult } from '../ai/tools.ts';
import type { VoiceReceipt, VoiceTransport } from '../ai/voice.ts';
import type { AudioRef } from '../core/schema.ts';
import { registerStorageAudioPath } from '../engine/fake/imported-audio.ts';
import type { EngineCommand, EngineConnection, EngineEvent } from '../engine/protocol.ts';
import {
  CHANNELS,
  type AiEvent,
  type AiStatus,
  type BuiltSkill,
  type HostAi,
  type HostApi,
  type HostBridge,
  type HostGenerate,
  type HostSamples,
  type HostSkills,
  type HostStorage,
  type HostVoice,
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
  const imports = new Map<string, Map<string, Blob>>();
  return {
    listProjects: () => call('listProjects') as ReturnType<HostStorage['listProjects']>,
    loadProject: (name) => call('loadProject', name) as ReturnType<HostStorage['loadProject']>,
    saveProject: (name, project) => call('saveProject', name, project) as Promise<void>,
    async importAudio(project, file) {
      const snapshot = new Blob([file.bytes.slice()]);
      const ref = (await call('importAudio', project, file)) as AudioRef;
      let files = imports.get(project);
      if (!files) {
        files = new Map();
        imports.set(project, files);
      }
      // The host chooses the final file name when several takes share a name.
      files.set(ref.file, snapshot);
      return ref;
    },
    async pathOf(project, file) {
      const path = (await call('pathOf', project, file)) as string;
      registerStorageAudioPath(path, imports.get(project)?.get(file));
      return path;
    },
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

function voiceTransport(bridge: HostBridge): VoiceTransport {
  async function submit(method: keyof VoiceTransport, ...args: unknown[]): Promise<VoiceReceipt> {
    const receipt = await bridge.invoke(CHANNELS.ai, method, ...args);
    return receipt === 'accepted' || receipt === 'not-sent' ? receipt : 'unknown';
  }
  return {
    sendVoice: (request) => submit('sendVoice', request),
    steerVoice: (id, text) => submit('steerVoice', id, text),
  };
}

function ai(bridge: HostBridge): HostAi {
  return {
    ...voiceTransport(bridge),
    status: () => bridge.invoke(CHANNELS.ai, 'status') as Promise<AiStatus>,
    onStatus: (listener) => bridge.on(CHANNELS.aiStatus, (status) => listener(status as AiStatus)),
    send: (request) => void bridge.invoke(CHANNELS.ai, 'send', request),
    steer: (id, text) => void bridge.invoke(CHANNELS.ai, 'steer', id, text),
    stop: (id) => void bridge.invoke(CHANNELS.ai, 'stop', id),
    setModel: (id) => void bridge.invoke(CHANNELS.ai, 'setModel', id),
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
    voice: {
      status: () => bridge.invoke(CHANNELS.voice, 'status') as ReturnType<HostVoice['status']>,
      token: () => bridge.invoke(CHANNELS.voice, 'token') as Promise<string>,
    },
    engine: engine(bridge),
    generate: {
      prepareSource: (project, durationSec) =>
        bridge.invoke(CHANNELS.generate, 'prepareSource', project, durationSec) as ReturnType<
          HostGenerate['prepareSource']
        >,
      discardSource: (...args) =>
        bridge.invoke(CHANNELS.generate, 'discardSource', ...args) as Promise<void>,
      generate: (request) =>
        bridge.invoke(CHANNELS.generate, request) as ReturnType<HostGenerate['generate']>,
    },
    samples: {
      list: () => bridge.invoke(CHANNELS.samples, 'list') as ReturnType<HostSamples['list']>,
      bytes: (id) =>
        bridge.invoke(CHANNELS.samples, 'bytes', id) as ReturnType<HostSamples['bytes']>,
      onChange: (listener) => bridge.on(CHANNELS.samplesChanged, listener),
    },
    storage: storage(bridge),
    skills: skills(bridge),
    ai: ai(bridge),
  };
}
