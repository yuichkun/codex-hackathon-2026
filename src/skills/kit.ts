// CONTRACT 4 of 5: the API the app provides to skills through 'kit'.
//
// A skill is a reusable musical idea (docs/context.md, "スキル"): a RULE that turns values and
// context into notes, the CONTROLS that move the rule, and the values. Skills are written by the
// AI inside the app, at run time, in the library folder:
//
//   <library>/skills/<name>/skill.ts    default export: defineSkill({ ... })
//   <library>/skills/<name>/README.md   the idea in words: what it is for, what each control decides
//
// A skill may import 'kit' and use relative paths to modules bundled in its own skill folder.
// External packages are unavailable. Only `surface` may use the DOM. Skills must not use the
// network, timers or global state.
//
//   import { defineSkill, number, xy } from 'kit';
//   export default defineSkill({
//     title: 'Pulse that thickens',
//     description: 'Repeats one pitch; density decides how many strokes fall in a beat.',
//     controls: {
//       pitch: pitch({ label: 'Pitch', default: 60 }),
//       density: number({ label: 'Density', min: 1, max: 8, step: 1, default: 2, unit: 'per beat' }),
//     },
//     generate({ values, value, range, context }) {
//       const notes = [];
//       for (let beat = 0; beat * context.beatTicks < range.length; beat++) {
//         const at = beat * context.beatTicks;
//         const n = Math.round(value('density', at));
//         for (let i = 0; i < n; i++)
//           notes.push({ pitch: values.pitch, start: at + Math.round((i * context.beatTicks) / n),
//                        length: Math.round(context.beatTicks / n / 2), velocity: i ? 70 : 100 });
//       }
//       return { notes };
//     },
//   });
//
// Do not change this file inside a feature task: ask (AGENTS.md, "Contracts").

// ---- Controls -----------------------------------------------------------------------------------
//
// A control is a musical decision, named and explained for the musician. Declare one per decision
// that shapes the idea; do not expose every number the code happens to use. The app draws each
// kind with a ready-made part. When no kind fits the decision, write a `surface`.

interface ControlBase {
  label: string;
  /** What it changes in the music, in a sentence. Shown on hover, and read by the AI. */
  help?: string;
  /** Controls with the same group are shown together. */
  group?: string;
}

/** A number. It may follow a line over the region instead of holding one value (read it with `value(name, at)`). */
export interface NumberControl extends ControlBase {
  kind: 'number';
  default: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
}
/** One of a few options. */
export interface ChoiceControl extends ControlBase {
  kind: 'choice';
  default: string;
  options: string[];
}
/** On or off. */
export interface ToggleControl extends ControlBase {
  kind: 'toggle';
  default: boolean;
}
/** A MIDI note number, shown by name. */
export interface PitchControl extends ControlBase {
  kind: 'pitch';
  default: number;
  min?: number;
  max?: number;
}
/** Pitch classes, 0 (C) to 11 (B): a scale or a chord. */
export interface PitchSetControl extends ControlBase {
  kind: 'pitchSet';
  default: number[];
}
/** A point on a plane, each axis 0..1. Value: [x, y]. */
export interface XYControl extends ControlBase {
  kind: 'xy';
  default: [number, number];
  /** What each axis means: [across, up]. */
  axes: [string, string];
}
/** A shape drawn by hand over the length of the region. Value: heights 0..1, evenly spaced from start to end. */
export interface CurveControl extends ControlBase {
  kind: 'curve';
  default: number[];
  /** What 0 and 1 mean: ['sparse', 'dense']. */
  ends?: [string, string];
}
/** Rows of steps, each on or off. Value: rows × steps. */
export interface StepsControl extends ControlBase {
  kind: 'steps';
  default: boolean[][];
  rows: string[];
  steps: number;
}
/** A seed for random choices: the same seed gives the same result. */
export interface SeedControl extends ControlBase {
  kind: 'seed';
  default: number;
}
/** Free text the rule reads itself. */
export interface TextControl extends ControlBase {
  kind: 'text';
  default: string;
}

export type Control =
  | NumberControl
  | ChoiceControl
  | ToggleControl
  | PitchControl
  | PitchSetControl
  | XYControl
  | CurveControl
  | StepsControl
  | SeedControl
  | TextControl;
export type Controls = Record<string, Control>;

/** The value type of a control, and of all of a skill's controls. */
export type ValueOf<C extends Control> = C['default'];
export type Values<C extends Controls> = { [N in keyof C]: ValueOf<C[N]> };

type Spec<C extends Control> = Omit<C, 'kind'>;
export const number = (c: Spec<NumberControl>): NumberControl => ({ kind: 'number', ...c });
export const choice = (c: Spec<ChoiceControl>): ChoiceControl => ({ kind: 'choice', ...c });
export const toggle = (c: Spec<ToggleControl>): ToggleControl => ({ kind: 'toggle', ...c });
export const pitch = (c: Spec<PitchControl>): PitchControl => ({ kind: 'pitch', ...c });
export const pitchSet = (c: Spec<PitchSetControl>): PitchSetControl => ({
  kind: 'pitchSet',
  ...c,
});
export const xy = (c: Spec<XYControl>): XYControl => ({ kind: 'xy', ...c });
export const curve = (c: Spec<CurveControl>): CurveControl => ({ kind: 'curve', ...c });
export const steps = (c: Spec<StepsControl>): StepsControl => ({ kind: 'steps', ...c });
export const seed = (c: Spec<SeedControl>): SeedControl => ({ kind: 'seed', ...c });
export const text = (c: Spec<TextControl>): TextControl => ({ kind: 'text', ...c });

// ---- The rule -----------------------------------------------------------------------------------

/** A note as skills read and write it. Times are ticks from the start of the region. */
export interface SkillNote {
  /** MIDI note number, 60 = middle C. */
  pitch: number;
  /** WRITTEN start and length (what the score shows). */
  start: number;
  length: number;
  /** Played strength, 1..127. Default 80. */
  velocity?: number;
  /** Played start minus written start, and played length minus written length. Default 0. Use these to make a line breathe; keep `start` on the grid. */
  startOffset?: number;
  lengthOffset?: number;
  spelling?: string;
}

export interface SkillContext {
  /** Ticks per quarter note (960). */
  ppq: number;
  tempoBpm: number;
  meter: { numerator: number; denominator: number };
  /** Ticks in a beat and in a bar of the meter. */
  beatTicks: number;
  barTicks: number;
  /** Where the region starts in the piece, in ticks: tells where bar lines fall inside the region. */
  regionStart: number;
  track: { id: string; name: string; instrument: string | null };
  /** What the other tracks play while this region lasts, in this region's time. Use it to fit in. */
  surroundings: { track: string; name: string; notes: SkillNote[] }[];
}

export interface SkillInput<C extends Controls> {
  values: Values<C>;
  /**
   * A number control at a moment (ticks from the start of the region): its value, or the value of
   * the line it follows there. Use it instead of `values.x` wherever the number may change over
   * the region.
   */
  value(
    name: { [N in keyof C]: C[N] extends NumberControl ? N : never }[keyof C],
    at: number,
  ): number;
  /** The region to fill. */
  range: { length: number };
  context: SkillContext;
  /** The notes of each region given as material (a phrase the musician played), in that region's own time. */
  material: SkillNote[][];
  /** The sound files of the sample library (<library>/samples/), to place pieces of with `audio`. */
  samples: SkillSample[];
  seed: number;
  /** 0 <= x < 1, the same sequence for the same seed. Use it instead of Math.random. */
  random(): number;
}

/** A sound file of the sample library, as the skill sees it. What is known comes from its name and folder. */
export interface SkillSample {
  /** Give it back in a SkillSlice. */
  id: string;
  name: string;
  /** Its length in seconds. */
  seconds: number;
  bpm?: number;
  key?: string;
  /** "drums", "bass", "vocals", or the name of its folder. */
  kind?: string;
  tags: string[];
}

/**
 * A piece of a sample placed in the region. It plays at the file's own speed and pitch: there is
 * no stretching, so pick samples whose bpm fits `context.tempoBpm`, or one-shots.
 */
export interface SkillSlice {
  /** A SkillSample id. */
  sample: string;
  /** Where the piece starts, in ticks from the start of the region. */
  at: number;
  /** How long it sounds, in ticks. */
  length: number;
  /** Where in the file it starts, in seconds. Default 0. */
  offsetSec?: number;
  /** Default 0. */
  gainDb?: number;
}

export interface SkillOutput {
  notes: SkillNote[];
  /** Pieces of samples to sound in the region, next to the notes. */
  audio?: SkillSlice[];
  /** MIDI controllers, ticks from the start of the region (64 = sustain pedal). */
  controllers?: { at: number; controller: number; value: number }[];
  /** One line shown under the controls: what the rule did ("5 groups, the last one cut short"). */
  note?: string;
}

// ---- A control surface of the skill's own ---------------------------------------------------------

/**
 * What a `surface` gets. The surface is the skill's own input screen, for a decision none of the
 * ready-made controls fits (a pad with candidates to pick from, a shape to draw on). It runs in
 * an isolated frame: it cannot reach the app except through this.
 */
export interface SurfaceKit<C extends Controls> {
  /** The values now. */
  readonly values: Values<C>;
  /**
   * Changes values. The music follows at once. While a gesture lasts, pass `{ live: true }`; end
   * the gesture with a plain `set` (or `commit()`), which makes the whole gesture one step of undo.
   */
  set(patch: Partial<Values<C>>, options?: { live?: boolean }): void;
  commit(): void;
  /** Called when values change from elsewhere (undo, the AI, a ready-made control). */
  onChange(listener: (values: Values<C>) => void): () => void;
  /** Runs the rule with other values, without changing anything: what would come out. */
  preview(patch: Partial<Values<C>>): Promise<SkillOutput>;
  /** Plays an output in place of the region's own, looping, until called with null. For comparing candidates by ear. */
  audition(output: SkillOutput | null): void;
  readonly context: SkillContext;
  /** The size of the frame in CSS pixels, and when it changes. */
  readonly size: { width: number; height: number };
  onResize(listener: (size: { width: number; height: number }) => void): () => void;
}

// ---- The skill ------------------------------------------------------------------------------------

export interface Skill<C extends Controls = Controls> {
  title: string;
  /** The musical idea in one or two sentences. The AI reads it to decide when to use the skill. */
  description: string;
  controls: C;
  /**
   * The rule. PURE: the same input gives the same output. No DOM, no network, no timers, no
   * Math.random (use `random()`), no state kept between calls. It runs in a Worker on every
   * change of a value, so it must return within about 50 ms for a region of 16 bars; a run that
   * takes too long is stopped. Keep written starts on the grid and put expressive timing in the
   * offsets. Notes may not start before 0 or at/after `range.length`.
   */
  generate(input: SkillInput<C>): SkillOutput;
  /**
   * Optional. Draws the skill's own control surface into `root` and returns a function that
   * removes it. The ready-made controls stay available next to it.
   */
  surface?(root: HTMLElement, kit: SurfaceKit<C>): void | (() => void);
}

export const defineSkill = <C extends Controls>(skill: Skill<C>): Skill<C> => skill;
