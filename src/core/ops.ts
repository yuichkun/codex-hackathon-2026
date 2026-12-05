// CONTRACT 2 of 5: operations, the only way a Project changes.
//
// A person's gesture on the screen, an AI's tool call and a skill's output all become the same
// operations, applied through the same store (docs/architecture.md, axis 2). That is what makes a
// change visible to everyone, attributable and undoable.
//
// Callers send intents (Op). Applying is PURE and ATOMIC: `apply(project, tx)` returns a new
// Project, or an error and the input untouched. No op may leave the project half changed.
//
// This file is types only. The implementation is src/core/apply.ts and src/core/store.ts.
// Do not change this file inside a feature task: ask (AGENTS.md, "Contracts").
import type {
  AudioRef,
  ControlValue,
  ControllerEvent,
  CurvePoint,
  LinePoint,
  LineTarget,
  Loop,
  Meter,
  NoteId,
  PluginRef,
  Project,
  RegionId,
  Session,
  SlotId,
  Ticks,
  TrackId,
  AudioSlice,
} from './schema.ts';

/** A note to add. Missing fields take the defaults: velocity 80, offsets 0. The id is assigned. */
export interface NewNote {
  pitch: number;
  start: Ticks;
  length: Ticks;
  velocity?: number;
  startOffset?: Ticks;
  lengthOffset?: Ticks;
  spelling?: string;
}

/** Fields of an existing note to change. */
export interface NotePatch {
  id: NoteId;
  pitch?: number;
  start?: Ticks;
  length?: Ticks;
  velocity?: number;
  startOffset?: Ticks;
  lengthOffset?: Ticks;
  /** null removes the spelling. */
  spelling?: string | null;
}

export type Op =
  // ---- Project ------------------------------------------------------------------------------
  | {
      op: 'setProject';
      name?: string;
      tempoBpm?: number;
      meter?: Meter;
      bars?: number;
      loop?: Partial<Loop>;
    }
  // ---- Tracks -------------------------------------------------------------------------------
  /** Creates a track ("t<n>"). `index` is where it goes; default: at the end. */
  | { op: 'addTrack'; name?: string; index?: number }
  | { op: 'removeTrack'; track: TrackId }
  /** `index` moves the track. */
  | {
      op: 'setTrack';
      track: TrackId;
      name?: string;
      volumeDb?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      index?: number;
    }
  // ---- Plugins ------------------------------------------------------------------------------
  /** Puts a plugin on the track as its instrument ("s<n>"), replacing the one before. null removes it. */
  | { op: 'setInstrument'; track: TrackId; plugin: PluginRef | null }
  /** Adds an insert effect ("s<n>"). */
  | { op: 'addEffect'; track: TrackId; plugin: PluginRef; index?: number }
  | { op: 'removeEffect'; track: TrackId; slot: SlotId }
  /**
   * Changes a plugin slot. `params` are merged (parameter id → 0..1): this is how a person or the
   * AI turns a plugin's knob. `state` replaces the captured state.
   */
  | {
      op: 'setPlugin';
      track: TrackId;
      slot: SlotId;
      bypass?: boolean;
      state?: string;
      params?: Record<string, number>;
    }
  // ---- Regions ------------------------------------------------------------------------------
  /** Creates a region of notes ("r<n>") with source 'manual'. */
  | {
      op: 'addNoteRegion';
      track: TrackId;
      start: Ticks;
      length: Ticks;
      name?: string;
      notes?: NewNote[];
    }
  /** Creates a region of audio ("r<n>"). `length` defaults to the file's duration at the project tempo. */
  | {
      op: 'addAudioRegion';
      track: TrackId;
      start: Ticks;
      audio: AudioRef;
      length?: Ticks;
      offsetSec?: number;
      gainDb?: number;
      name?: string;
    }
  | { op: 'removeRegion'; region: RegionId }
  /** `track` moves the region to another track. `gainDb` and `offsetSec` are for audio regions only. */
  | {
      op: 'setRegion';
      region: RegionId;
      start?: Ticks;
      length?: Ticks;
      name?: string;
      mute?: boolean;
      track?: TrackId;
      gainDb?: number;
      offsetSec?: number;
    }
  // ---- Notes (regions of notes with source 'manual', or written by the skill runtime) ---------
  | { op: 'addNotes'; region: RegionId; notes: NewNote[] }
  | { op: 'removeNotes'; region: RegionId; notes: NoteId[] }
  /** Changes fields of existing notes: move, resize, set strength, humanize. */
  | { op: 'setNotes'; region: RegionId; notes: NotePatch[] }
  /**
   * Replaces everything in the region. All notes get new ids. `slices` replaces the region's
   * pieces of sound files too (absent: the region ends up with none).
   */
  | {
      op: 'replaceNotes';
      region: RegionId;
      notes: NewNote[];
      controllers?: ControllerEvent[];
      slices?: AudioSlice[];
    }
  | { op: 'setControllers'; region: RegionId; controllers: ControllerEvent[] }
  // ---- Lines (automation) -------------------------------------------------------------------
  /** Sets the whole line for a target of the track. Empty `points` removes the line. */
  | { op: 'setLine'; track: TrackId; target: LineTarget; points: LinePoint[] }
  // ---- Skill regions ------------------------------------------------------------------------
  /**
   * Creates a region of notes ("r<n>") whose source is a skill. It starts empty: the skill runtime
   * fills it (see "Skill regions" below). Missing values take the skill's defaults at run time.
   */
  | {
      op: 'placeSkill';
      track: TrackId;
      start: Ticks;
      length: Ticks;
      skill: string;
      values?: Record<string, ControlValue>;
      material?: RegionId[];
      seed?: number;
      name?: string;
    }
  /**
   * Changes what a skill region is made from. `values` are merged. In `curves`, null removes one.
   * When the author is a person, the names in `values` join the region's `touched`.
   */
  | {
      op: 'setSkill';
      region: RegionId;
      values?: Record<string, ControlValue>;
      curves?: Record<string, CurvePoint[] | null>;
      material?: RegionId[];
      seed?: number;
      skill?: string;
    }
  /** Turns a skill region into ordinary notes: source becomes 'manual', with `origin` remembering the skill. */
  | { op: 'detachSkill'; region: RegionId }
  /** The reverse: source becomes `origin` again, and the runtime writes the notes anew (hand edits are lost). */
  | { op: 'relinkSkill'; region: RegionId };

/** Who made a change. Shown in the history and on the screen. */
export type Author =
  | { kind: 'human' }
  /** `agent` names the AI: "codex", "voice", … */
  | { kind: 'ai'; agent: string }
  /** The skill runtime, writing a skill region's derived content. */
  | { kind: 'skill'; region: RegionId }
  /** The engine: a recorded performance, a captured plugin state. */
  | { kind: 'engine' };

/** Operations applied together or not at all. One transaction is one step of undo, unless `derived`. */
export interface Transaction {
  ops: Op[];
  author: Author;
  /** What the history shows, in English: "Add 8 notes". */
  label?: string;
  /**
   * Derived content: a skill region's notes written after its values changed. It joins the step
   * that caused it instead of making a step of its own, so one undo takes back the value AND the
   * notes it produced.
   *
   * "The step that caused it" is the latest step in the history that changed what that region is
   * made from: a placeSkill, setSkill or relinkSkill on it, or a change to its length or to one of
   * its material regions. Other steps may have been committed in between; the derived content
   * does not join those. When no such step is left in the history, it joins the latest step.
   */
  derived?: boolean;
  /**
   * One continuous gesture (dragging a note, a fader, a skill's control): every transaction that
   * carries the same gesture id, one after another, is ONE step of undo. Each still applies at
   * once, so the music follows the hand. Use a fresh id per gesture.
   */
  gesture?: string;
}

export interface OpError {
  /** Index of the op that failed. */
  index: number;
  code: 'not_found' | 'invalid' | 'conflict';
  /** One sentence the AI can act on: what is wrong and what would be accepted. */
  message: string;
}

export type Applied =
  | {
      ok: true;
      project: Project;
      /** For each op, the id it created (track, slot or region), or null. */
      created: (string | null)[];
    }
  | { ok: false; error: OpError };

/** src/core/apply.ts exports `apply` with this signature. */
export type Apply = (project: Project, tx: Transaction) => Applied;

export interface HistoryStep {
  id: number;
  author: Author;
  label: string;
  /** Milliseconds since the epoch. */
  at: number;
}

export type StoreChange =
  | { kind: 'project'; project: Project; step: HistoryStep | null; undone?: boolean }
  | { kind: 'session'; session: Session };

/**
 * The one place the live Project is held. src/core/store.ts exports `createStore(project?)`.
 * Views read `project` and `session`, send transactions with `commit`, and subscribe.
 */
export interface Store {
  readonly project: Project;
  readonly session: Session;
  /** Applies a transaction. On success the project is replaced and listeners are told. */
  commit(tx: Transaction): Applied;
  /** Takes back the last step (with the derived content that joined it). False when there is none. */
  undo(): boolean;
  redo(): boolean;
  /** Oldest first. */
  readonly history: readonly HistoryStep[];
  /** Replaces the whole project (opening a file). Clears the history. */
  load(project: Project): void;
  /** Session changes are not operations: not saved, not undoable. */
  setSession(patch: Partial<Session>): void;
  subscribe(listener: (change: StoreChange) => void): () => void;
}

// ---- Rules `apply` enforces ------------------------------------------------------------------
//
// - Ids named by an op must exist ('not_found').
// - tempoBpm 20..400. meter.numerator 1..32. bars >= 1. loop.length > 0, loop.start >= 0.
// - volumeDb -60..12, pan -1..1. Plugin params and 'param' line values 0..1.
// - Region start >= 0, length > 0. Note length > 0, pitch 0..127, velocity 1..127,
//   written start >= 0. Ticks are integers ('invalid' otherwise; never round silently).
// - addNotes, removeNotes, setNotes, replaceNotes and setControllers on a region whose source is
//   'skill' are refused ('conflict': "detach the region to edit its notes") unless the author is
//   that region's skill ({ kind: 'skill', region }). They are refused on audio regions.
// - setSkill, detachSkill on a region that is not a skill region are refused; relinkSkill needs
//   an `origin`.
// - removeRegion also removes the region from every other region's `material`.
// - removeEffect / setInstrument(null) also remove lines that target the removed slot.
// - Line points are stored sorted by `at`.
//
// ---- Skill regions ----------------------------------------------------------------------------
//
// placeSkill, setSkill and relinkSkill only change what the region is made from. Whoever runs
// skills (src/skills/, the runtime) watches the store: when a skill region's source, length or
// material changes, it runs the skill's `generate` and commits
//   { ops: [{ op: 'replaceNotes', region, notes, controllers }],
//     author: { kind: 'skill', region }, derived: true }
// Undoing the step restores the earlier source AND the earlier notes from the history, without
// running the skill again.
