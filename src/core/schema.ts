// CONTRACT 1 of 5: the project document (the intermediate representation).
//
// It is the single source of truth. Sound, the piano roll and the notation are projections of it
// (docs/architecture.md, axis 1). It is plain JSON data: no classes, no functions, no Dates.
// Nothing changes a Project except operations (ops.ts). Treat every value as immutable.
//
// Changing this file changes what every module agrees on. Do not change it inside a feature
// task: ask (AGENTS.md, "Contracts").

/** Musical time in ticks. Always an integer. PPQ ticks make one quarter note. */
export type Ticks = number;
/** Ticks per quarter note. Divisible by 2, 3 and 5: 16ths (240), triplet 8ths (320) and quintuplet 16ths (192) are exact. */
export const PPQ = 960;

/** Ids are short and readable ("t1", "r3", "n12", "s2") because the AI reads and writes them. */
export type TrackId = string;
export type RegionId = string;
export type NoteId = string;
export type SlotId = string;

export interface Project {
  schema: 1;
  name: string;
  /** One tempo for the whole piece, in quarter notes per minute. Tempo changes are out of scope. */
  tempoBpm: number;
  /** One meter for the whole piece. */
  meter: Meter;
  /** How many bars the timeline shows at least. Content may reach further; views show whichever is longer. */
  bars: number;
  loop: Loop;
  /** Top to bottom on the timeline. */
  tracks: Track[];
  /** The next number for each id prefix ("t", "r", "n", "s"). Ids are never reused. Only ops advance it. */
  nextId: Record<string, number>;
}

export interface Meter {
  /** Beats in a bar. */
  numerator: number;
  /** The note value of one beat. */
  denominator: 2 | 4 | 8 | 16;
}

export interface Loop {
  enabled: boolean;
  start: Ticks;
  length: Ticks;
}

/**
 * One mixer channel. A track may hold note regions (played by its instrument) and audio regions
 * (played as they are) side by side; both pass through its effects, volume and pan.
 */
export interface Track {
  id: TrackId;
  name: string;
  /** The plugin that plays this track's notes. null: the engine's built-in sound. */
  instrument: PluginSlot | null;
  /** Insert effects, in order. */
  effects: PluginSlot[];
  /** -60 to 12. Default 0. */
  volumeDb: number;
  /** -1 (left) to 1 (right). Default 0. */
  pan: number;
  mute: boolean;
  solo: boolean;
  /** In no particular order. Regions on one track may overlap. */
  regions: Region[];
  /** At most one line per target. */
  lines: Line[];
}

/** Which plugin, as the engine's plugin list names it (engine/protocol.ts, PluginInfo). */
export interface PluginRef {
  format: 'VST3' | 'AU';
  /** The engine's identifier for the plugin. Opaque. */
  uid: string;
  name: string;
  vendor?: string;
}

export interface PluginSlot {
  id: SlotId;
  plugin: PluginRef;
  /** The plugin's own state as the engine captured it (opaque, base64). Applied once, when the plugin is loaded. */
  state?: string;
  /** Parameter values set through operations: parameter id → 0..1. Applied after `state`. */
  params: Record<string, number>;
  bypass: boolean;
}

export type Region = NoteRegion | AudioRegion;

interface RegionBase {
  id: RegionId;
  /** Where the region starts in the piece. */
  start: Ticks;
  length: Ticks;
  name?: string;
  mute: boolean;
  /** Where the content came from. */
  source: RegionSource;
}

export interface NoteRegion extends RegionBase {
  kind: 'notes';
  /** In no particular order. A note may start before 0 or end after `length` only through its played offsets. */
  notes: Note[];
  /** Pedal and other MIDI controllers recorded with the notes. */
  controllers: ControllerEvent[];
  /**
   * Pieces of sound files a skill placed in the region (a mashup, a chopped loop). They sound on
   * the region's track next to the notes. Absent means none. Only a skill writes them.
   */
  slices?: AudioSlice[];
}

/** A piece of a sound file inside a note region. */
export interface AudioSlice {
  audio: AudioRef;
  /** Where the piece starts, in ticks from the start of the region. */
  at: Ticks;
  length: Ticks;
  /** Where in the file the piece starts, in seconds. */
  offsetSec: number;
  /** Default 0. */
  gainDb: number;
}

export interface AudioRegion extends RegionBase {
  kind: 'audio';
  audio: AudioRef;
  /** Where in the file playback starts, in seconds. */
  offsetSec: number;
  /** Default 0. */
  gainDb: number;
}

/** A sound file inside the project folder. */
export interface AudioRef {
  /** Path from the project folder, e.g. "audio/rain.wav". */
  file: string;
  durationSec: number;
}

/**
 * A note keeps WHERE IT IS WRITTEN and HOW IT IS PLAYED apart (docs/architecture.md, axis 3).
 * Notation reads only the written fields. Sound reads both: it starts at `start + startOffset`
 * and lasts `length + lengthOffset`. Making a line sound human moves the offsets and the
 * velocity, never the written position, so the score stays clean.
 */
export interface Note {
  id: NoteId;
  /** MIDI note number; 60 is middle C (C4). An integer today. */
  pitch: number;
  /** How notation spells it when that matters ("C#4", "Db4"). Notation chooses when absent. */
  spelling?: string;
  /** Written start, from the start of the region. */
  start: Ticks;
  /** Written length. More than 0. */
  length: Ticks;
  /** Played strength, 1 to 127. */
  velocity: number;
  /** Played start minus written start. Negative is early. 0 when played as written. */
  startOffset: Ticks;
  /** Played length minus written length. 0 when played as written. */
  lengthOffset: Ticks;
}

export interface ControllerEvent {
  /** From the start of the region. */
  at: Ticks;
  /** MIDI controller number. 64 is the sustain pedal. */
  controller: number;
  /** 0 to 127. */
  value: number;
}

/**
 * Where a region's content came from. Derived content remembers what made it, so it can be made
 * again when its source changes.
 */
export type RegionSource =
  | {
      /** Written by hand, played in, or written by the AI note by note. */
      kind: 'manual';
      /** Set when a skill region was detached: what made it, so it can be linked again. */
      origin?: SkillSource;
    }
  | SkillSource
  | {
      /** Audio returned by a generative service (reserved; nothing writes it yet). */
      kind: 'generated';
      service: string;
      prompt?: string;
      from: RegionId[];
    };

/**
 * The region is the output of a skill. Its notes and controllers are DERIVED: the skill runtime
 * writes them again whenever anything in here changes (ops.ts, "Skill regions"). People change
 * the values, not the notes; to edit the notes by hand, detach the region first.
 */
export interface SkillSource {
  kind: 'skill';
  /** The skill's folder name in the library. */
  skill: string;
  /** Control values by control name (skills/kit.ts). */
  values: Record<string, ControlValue>;
  /** Controls a person has set at least once. The others still hold what the AI or the skill's default put there. */
  touched: string[];
  /** Number controls that follow a line over the region instead of holding one value. */
  curves: Record<string, CurvePoint[]>;
  /** Regions whose notes are handed to the skill as material (a played phrase). */
  material: RegionId[];
  seed: number;
}

/** The value of one control. Which shape applies is the control's kind (skills/kit.ts). */
export type ControlValue = number | string | boolean | number[] | boolean[][];

export interface CurvePoint {
  /** Position in the region: 0 is its start, 1 its end. */
  at: number;
  value: number;
}

/** A value that changes over time (automation), attached to one target of a track. */
export interface Line {
  target: LineTarget;
  /** Sorted by `at`. Before the first point the value is the first point's; after the last, the last's. */
  points: LinePoint[];
}

export type LineTarget =
  /** Track volume. Values are dB. */
  | { kind: 'volume' }
  /** Track pan. Values are -1..1. */
  | { kind: 'pan' }
  /** A parameter of one of the track's plugins. Values are 0..1. */
  | { kind: 'param'; slot: SlotId; param: string }
  /** A MIDI controller sent to the track's instrument. Values are 0..127. */
  | { kind: 'controller'; controller: number };

export interface LinePoint {
  /** Position in the piece. */
  at: Ticks;
  value: number;
  /** How the value moves to the next point. Default 'linear'. */
  shape?: 'linear' | 'step';
}

/**
 * What the person is looking at and doing right now. It is not saved and not undoable, but it is
 * shared data, not view state: the AI reads it to understand "here" and "this", and may set it.
 */
export interface Session {
  playing: boolean;
  recording: boolean;
  playhead: Ticks;
  selection: Selection;
  /** The track that hears the MIDI keyboard. */
  armedTrack: TrackId | null;
  /** The region open in the piano roll, the notation and the skill panel. */
  focusedRegion: RegionId | null;
}

export interface Selection {
  tracks: TrackId[];
  regions: RegionId[];
  notes: NoteId[];
  /** A marked time range, when there is one. */
  range: { start: Ticks; length: Ticks } | null;
}

export function emptyProject(name = 'Untitled'): Project {
  return {
    schema: 1,
    name,
    tempoBpm: 120,
    meter: { numerator: 4, denominator: 4 },
    bars: 16,
    loop: { enabled: true, start: 0, length: PPQ * 4 * 4 },
    tracks: [],
    nextId: {},
  };
}

export function emptySession(): Session {
  return {
    playing: false,
    recording: false,
    playhead: 0,
    selection: { tracks: [], regions: [], notes: [], range: null },
    armedTrack: null,
    focusedRegion: null,
  };
}
