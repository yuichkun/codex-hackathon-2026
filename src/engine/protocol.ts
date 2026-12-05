// CONTRACT 3 of 5: the conversation with the engine.
//
// The engine makes sound. It does NOT know the Project: it plays a Plan, a flat list of what
// sounds when, compiled from the Project in TypeScript (src/engine/plan.ts). Everything musical
// (written vs played time, skills, where content came from) stays on the TypeScript side, so the
// engine stays thin (docs/architecture.md, "エンジンを薄くする").
//
// Two engines speak this protocol:
//   - the native engine (engine/, C++/JUCE): hosts VST3/AU plugins, runs on a Mac only;
//   - the stand-in engine (src/engine/fake/, Web Audio): simple built-in sounds, runs anywhere,
//     including tests and the cloud.
// Code above the engine talks to an EngineConnection and must not care which one it is.
//
// On the wire (native engine): one JSON object per line ("\n"), UTF-8, over a local TCP socket.
// The host starts the engine with `--port <n>`; the engine listens on 127.0.0.1:<n> and the host
// connects (retrying for a few seconds while the engine starts). The binary is
// engine/dist/Engine.app/Contents/MacOS/Engine in the repository; ENGINE_BIN overrides it.
// Do not change this file inside a feature task: ask (AGENTS.md, "Contracts").

export const ENGINE_PROTOCOL = 1;

// ---- The plan --------------------------------------------------------------------------------

/**
 * Everything the engine plays, replaced as a whole with `setPlan`. Times are ticks from the start
 * of the piece at `ppq` ticks per quarter note, already SOUNDING times (written time plus played
 * offsets). The sender may send a new plan many times a second; the engine swaps to it at the
 * next audio block, while playing.
 */
export interface Plan {
  /** Grows with every plan sent. The engine ignores a plan older than the one it has. */
  version: number;
  ppq: number;
  tempoBpm: number;
  meter: { numerator: number; denominator: number };
  loop: { enabled: boolean; start: number; length: number };
  tracks: PlanTrack[];
}

export interface PlanTrack {
  id: string;
  /** null: the engine's built-in sound. */
  instrument: PlanPlugin | null;
  effects: PlanPlugin[];
  volumeDb: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  /** Sorted by start. Muted regions are already left out. */
  notes: PlanNote[];
  /** Sorted by at. */
  controllers: PlanController[];
  lines: PlanLine[];
  audio: PlanAudio[];
}

/**
 * A plugin the track needs. The engine keeps plugins alive across plans by `slot`: a slot it
 * already has stays loaded and keeps whatever the person changed in the plugin's own window.
 * A slot it has not seen is loaded in the background (pluginStatus tells how it goes); a slot
 * missing from the new plan is unloaded.
 */
export interface PlanPlugin {
  slot: string;
  format: 'VST3' | 'AU';
  uid: string;
  /** Applied once, when the engine first loads the slot. */
  state?: string;
  /** Parameter id → 0..1. Applied when the slot loads, and again for each value that differs from the last plan. */
  params: Record<string, number>;
  bypass: boolean;
}

export interface PlanNote {
  start: number;
  length: number;
  pitch: number;
  velocity: number;
}

export interface PlanController {
  at: number;
  controller: number;
  value: number;
}

/** A value that moves over time. The engine evaluates it once per audio block while playing. */
export interface PlanLine {
  target:
    | { kind: 'volume' }
    | { kind: 'pan' }
    | { kind: 'param'; slot: string; param: string }
    | { kind: 'controller'; controller: number };
  /** Sorted by at. Values in the target's unit (schema.ts, LineTarget). */
  points: { at: number; value: number; shape?: 'linear' | 'step' }[];
}

export interface PlanAudio {
  /** Absolute path of the sound file. */
  file: string;
  start: number;
  length: number;
  offsetSec: number;
  gainDb: number;
}

// ---- Commands (to the engine) -------------------------------------------------------------------

/** Commands with an `id` are answered by exactly one event carrying the same number in `re`. */
export type EngineCommand =
  | { cmd: 'setPlan'; plan: Plan }
  | { cmd: 'play' }
  | { cmd: 'stop' }
  /** Moves the playhead (while playing too). */
  | { cmd: 'seek'; ticks: number }
  /** Starts and stops capturing the MIDI keyboard into `midiIn` events with positions. */
  | { cmd: 'record'; on: boolean }
  /** Which track's instrument the MIDI keyboard plays. The engine plays it at once, without a round trip. */
  | { cmd: 'arm'; track: string | null }
  /** Plays one note now on a track's instrument (auditioning from the piano roll). */
  | { cmd: 'noteOn'; track: string; pitch: number; velocity: number }
  | { cmd: 'noteOff'; track: string; pitch: number }
  /** Answered by 'plugins'. */
  | { cmd: 'listPlugins'; id: number; rescan?: boolean }
  /** Shows or hides the plugin's own window. */
  | { cmd: 'showPlugin'; slot: string; show: boolean }
  /** Answered by 'params'. */
  | { cmd: 'getParams'; id: number; slot: string }
  /** Answered by 'state': the plugin's state as it is now, to store in the Project. */
  | { cmd: 'getState'; id: number; slot: string }
  /**
   * Writes a range to a sound file faster than real time, through the same plugins, and measures
   * it. Answered by 'rendered'. `tracks`: only these (default: all, as heard).
   */
  | { cmd: 'render'; id: number; start: number; length: number; tracks?: string[]; file: string }
  | { cmd: 'quit' };

// ---- Events (from the engine) -------------------------------------------------------------------

export type EngineEvent =
  /** Sent once, first. */
  | {
      ev: 'ready';
      protocol: number;
      engine: 'native' | 'fake';
      sampleRate: number;
      /** The engine build (native: the commit of engine/ it was built from). */
      build: string;
    }
  /** About 30 times a second while playing, and once on play, stop and seek. */
  | { ev: 'position'; ticks: number; playing: boolean }
  /** Peak levels in dB (-120 for silence), about 15 times a second. */
  | { ev: 'levels'; tracks: Record<string, number>; master: number }
  | {
      ev: 'pluginStatus';
      slot: string;
      status: 'loading' | 'ready' | 'failed';
      message?: string;
    }
  /** A parameter moved in the plugin's own window. */
  | { ev: 'paramChanged'; slot: string; param: string; value: number }
  /**
   * What was played on the MIDI keyboard. `ticks` is the position in the piece when the transport
   * is rolling, otherwise null. The engine has already sounded it.
   */
  | {
      ev: 'midiIn';
      track: string | null;
      ticks: number | null;
      message:
        | { type: 'noteOn'; pitch: number; velocity: number }
        | { type: 'noteOff'; pitch: number }
        | { type: 'controller'; controller: number; value: number };
    }
  | { ev: 'plugins'; re: number; plugins: PluginInfo[] }
  | { ev: 'params'; re: number; slot: string; params: ParamInfo[] }
  | { ev: 'state'; re: number; slot: string; state: string }
  | {
      ev: 'rendered';
      re: number;
      file: string;
      /** Highest sample peak in dB. 0 or more means it clips. */
      peakDb: number;
      /** Average level in dB. */
      rmsDb: number;
      seconds: number;
    }
  /** Something went wrong. `re` is set when it answers a command. */
  | { ev: 'error'; re?: number; message: string };

export interface PluginInfo {
  format: 'VST3' | 'AU';
  uid: string;
  name: string;
  vendor: string;
  /** true: makes sound from notes. false: an effect. */
  instrument: boolean;
}

export interface ParamInfo {
  id: string;
  name: string;
  /** 0..1 now. */
  value: number;
  /** The value as the plugin shows it ("440 Hz"). */
  text: string;
  default: number;
}

// ---- The connection ------------------------------------------------------------------------------

/** What code above the engine holds. The host gives the native one (host/api.ts); the stand-in implements it directly. */
export interface EngineConnection {
  readonly kind: 'native' | 'fake';
  send(command: EngineCommand): void;
  /** Sends a command that has an `id` and resolves with the event that answers it; rejects on an 'error' answer. */
  request<E extends EngineEvent & { re: number }>(
    command: Extract<EngineCommand, { id: number }>,
  ): Promise<E>;
  on(listener: (event: EngineEvent) => void): () => void;
}
