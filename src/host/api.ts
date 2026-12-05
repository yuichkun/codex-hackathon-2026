// What the page asks of its host. The host is what differs between places the page runs:
//   - 'electron': the Mac app. Node side in src/host/ (main.ts and one file per area).
//   - 'browser': a plain browser tab, for development, tests and the cloud. src/host/browser.ts
//     implements this in the page: the stand-in engine, storage in memory, no AI.
// Page code (src/app, src/core, src/skills, src/ai, src/engine) must work with either, and must
// not check which one it has: it asks through this interface.
//
// Do not change this file inside a feature task: ask (AGENTS.md, "Contracts").
import type { ToolCall, ToolResult } from '../ai/tools.ts';
import type { AudioRef, Project } from '../core/schema.ts';
import type { EngineConnection } from '../engine/protocol.ts';

export interface HostApi {
  readonly kind: 'electron' | 'browser';
  /** The native engine, or null when this host has none: the page then uses the stand-in engine. */
  readonly engine: EngineConnection | null;
  readonly samples: HostSamples | null;
  /** null when this host cannot generate audio. */
  readonly generate: HostGenerate | null;
  readonly storage: HostStorage;
  readonly skills: HostSkills;
  /** null when this host has no AI. */
  readonly ai: HostAi | null;
  /** A transcription credential from the Mac host, or null in a browser tab. */
  readonly voice: HostVoice | null;
}

export interface HostVoice {
  status(): Promise<{ state: 'off' | 'ready'; detail?: string }>;
  /** Mints a fresh, short-lived client secret after the person starts voice input. */
  token(): Promise<string>;
}

/** A restyle uses the current project folder and a one-use source returned by prepareSource. */
export type GenerateRequest =
  | {
      kind: 'cover';
      project: string;
      source: string;
      prompt: string;
      /** 0–1. A strength of 1 stays faithful to the source. Defaults to 1. */
      strength?: number;
      bpm?: number;
    }
  | {
      kind: 'repaint';
      project: string;
      source: string;
      prompt: string;
      /** Seconds from the beginning of the rendered region. */
      startSec: number;
      endSec: number;
    };

export interface GenerateResult {
  /** The saved file, ready for an addAudioRegion op. */
  audio: AudioRef;
  /** The service that generated the file, e.g. "fal-ai/ace-step-1.5/cover". */
  service: string;
}

export interface HostGenerate {
  /** Reserve an absolute render destination and a one-use identifier for this editor.
   * The source ends at the selected region's duration, before native effect tails. */
  prepareSource(project: string, durationSec: number): Promise<{ source: string; file: string }>;
  /** Release the render. Set pendingNative while the engine might still write its result. */
  discardSource(project: string, source: string, pendingNative?: boolean): Promise<void>;
  /** Rejects with an Error whose message can be shown in the editor. */
  generate(request: GenerateRequest): Promise<GenerateResult>;
}

/** An entry in the approved library. The path is relative to samples/ and only for display. */
export interface SampleInfo {
  id: string;
  name: string;
  path: string;
  seconds: number;
  bpm?: number;
  key?: string;
  kind?: string;
  tags: string[];
}

export interface HostSamples {
  list(): Promise<SampleInfo[]>;
  /** Read an audio entry previously returned by list(), using its opaque identifier. */
  bytes(id: string): Promise<Uint8Array>;
  onChange(listener: () => void): () => void;
}

/** Projects are folders in the library: <library>/projects/<name>/project.json and its audio/. */
export interface HostStorage {
  listProjects(): Promise<{ name: string; modifiedAt: number }[]>;
  loadProject(name: string): Promise<Project | null>;
  saveProject(name: string, project: Project): Promise<void>;
  /** Copies a sound file into the project's folder and says how to refer to it. */
  importAudio(project: string, file: { name: string; bytes: Uint8Array }): Promise<AudioRef>;
  /** The absolute path of a file of a project, for the engine (PlanAudio.file). */
  pathOf(project: string, file: string): Promise<string>;
}

/** A skill as the host built it from <library>/skills/<name>/skill.ts. */
export interface BuiltSkill {
  name: string;
  /** One self-contained ES module (the kit is bundled in) whose default export is the Skill. Absent when the build failed. The runtime runs it in a Worker. */
  code?: string;
  /** For a host that loads skills as modules instead of building them (the browser host): resolves to the Skill. The runtime then runs it in the page. */
  load?: () => Promise<unknown>;
  /** Why the build failed. */
  error?: string;
  /** README.md, when there is one. */
  readme?: string;
  /** Milliseconds since the epoch. */
  builtAt: number;
}

export interface HostSkills {
  list(): Promise<BuiltSkill[]>;
  /** Called with the rebuilt skill whenever its files change on disk (the AI wrote them), and with `code` and `error` both absent when it was deleted. */
  onChange(listener: (skill: BuiltSkill) => void): () => void;
  /** Where the library is on disk. Shown to the person and told to the AI. */
  libraryPath(): Promise<string>;
}

export interface AiStatus {
  state: 'off' | 'starting' | 'ready' | 'signin' | 'error';
  /** What to do about 'signin' or 'error'. */
  detail?: string;
  /** The model in use. */
  model?: string;
  /** The models this account can use, for the person to choose from. */
  models?: { id: string; name: string }[];
}

/** Progress of one request, in order. Exactly one 'done' ends it. */
export type AiEvent =
  | { id: string; kind: 'started' }
  /** A piece of the AI's reply as it arrives. */
  | { id: string; kind: 'delta'; text: string }
  /** A complete message of the AI. */
  | { id: string; kind: 'message'; text: string }
  /** What the AI is doing now, in a few words ("thinking", "writing skills/drift/skill.ts"). */
  | { id: string; kind: 'activity'; text: string }
  /** A tool call and how it ended, for showing what the AI did to the piece. */
  | { id: string; kind: 'tool'; name: string; ok: boolean; summary: string }
  | { id: string; kind: 'done'; status: 'completed' | 'interrupted' | 'failed'; error?: string };

export interface HostAi {
  status(): Promise<AiStatus>;
  onStatus(listener: (status: AiStatus) => void): () => void;
  /**
   * Starts a request in the project's conversation. `context` is the app's note about the moment
   * (what is selected, where the playhead is), sent ahead of the person's words.
   */
  send(request: { id: string; text: string; context: string }): void;
  /** Adds words to the running request without waiting for it to end (the person cut in). */
  steer(id: string, text: string): void;
  stop(id: string): void;
  /** Switches to another of `AiStatus.models`. Starts a new conversation with it. */
  setModel(id: string): void;
  onEvent(listener: (event: AiEvent) => void): () => void;
  /** The page runs the tools. The host passes each of the AI's tool calls here and returns the answer to the AI. */
  serveTools(run: (call: ToolCall) => Promise<ToolResult>): void;
}

/** In the Mac app the preload script puts the bridge here; src/host/electron-client.ts turns it into a HostApi. */
export interface HostBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (...args: unknown[]) => void): () => void;
}

/**
 * IPC channels between the page and the Electron main process. One area per file on the Node
 * side: engine-process.ts, storage.ts, skills-build.ts, ai-bridge.ts.
 */
export const CHANNELS = {
  /** page → host, invoke(method): 'status' or 'token' for voice input. */
  voice: 'voice',
  /** page → host: reserve or release a render destination, or restyle its audio. */
  generate: 'generate',
  /** page → host: list() or bytes(id); host → page: the catalogue has changed. */
  samples: 'samples',
  samplesChanged: 'samples:changed',
  /** page → host, send: one EngineCommand. */
  engineCommand: 'engine:command',
  /** host → page: one EngineEvent. */
  engineEvent: 'engine:event',
  /** page → host, invoke(method, ...args): the methods of HostStorage. */
  storage: 'storage',
  /** page → host, invoke(method, ...args): 'list' | 'libraryPath'. */
  skills: 'skills',
  /** host → page: one BuiltSkill. */
  skillChanged: 'skills:changed',
  /** page → host, invoke(method, ...args): 'status' | 'send' | 'steer' | 'stop'. */
  ai: 'ai',
  /** host → page: one AiStatus. */
  aiStatus: 'ai:status',
  /** host → page: one AiEvent. */
  aiEvent: 'ai:event',
  /** host → page: { callId, call: ToolCall }. The page answers on aiToolResult. */
  aiToolCall: 'ai:tool-call',
  /** page → host, send: { callId, result: ToolResult }. */
  aiToolResult: 'ai:tool-result',
} as const;

declare global {
  interface Window {
    hostBridge?: HostBridge;
  }
}
