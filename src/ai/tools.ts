// CONTRACT 5 of 5: the tools an AI has inside the app.
//
// The AI lives inside the app and works on the live project through these tools. They are
// defined ONCE here. Each AI that joins (Codex through the app-server, a voice model, a
// predictor) gets them through a thin adapter in its own way; none gets tools of its own.
// The tools run in the page (src/ai/handlers.ts), against the store, so an AI's edit is the same
// operation a person's gesture is (ops.ts).
//
// UNITS FOR THE AI. In every tool input and output:
//   - time is in QUARTER NOTES, as a number (1.5 = a dotted quarter), never ticks. The handlers
//     convert with core/time.ts (quartersToTicks, ticksToQuarters). A region's `start` counts
//     from the start of the piece; a note's `start` counts from the start of its region.
//   - a pitch may be a MIDI number (60) or a name ("C4", "F#3", "Bb2").
// Everything else is exactly the Op vocabulary of core/ops.ts.
//
// Do not change this file inside a feature task: ask (AGENTS.md, "Contracts").

export interface ToolResult {
  ok: boolean;
  /** What the AI reads. On failure: what is wrong and what would be accepted. */
  text: string;
}

export interface ToolSpec {
  name: string;
  /** Read by the AI: when to use the tool and what comes back. */
  description: string;
  /** JSON Schema of the input object. */
  input: Record<string, unknown>;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

/** The op vocabulary as the AI writes it. Kept next to the tool that takes it. */
export const OPS_REFERENCE = `
Each op is an object with "op" and its fields. Times are quarter notes. Pitches are MIDI numbers or names.
Ids look like t1 (track), r3 (region), n12 (note), s2 (plugin slot). Ids of things you create come back in the result.

Project:  {"op":"setProject","tempoBpm":96,"bars":16,"loop":{"enabled":true,"start":0,"length":16}}
Tracks:   {"op":"addTrack","name":"Strings"}   {"op":"removeTrack","track":"t2"}
          {"op":"setTrack","track":"t1","volumeDb":-6,"pan":0.2,"mute":false,"solo":false,"name":"Keys","index":0}
Plugins:  {"op":"setInstrument","track":"t1","plugin":{"format":"VST3","uid":"…","name":"…"}}   (plugin from list_plugins; null removes)
          {"op":"addEffect","track":"t1","plugin":{…}}   {"op":"removeEffect","track":"t1","slot":"s2"}
          {"op":"setPlugin","track":"t1","slot":"s1","params":{"<param id>":0.5},"bypass":false}   (param ids from get_plugin_params; values 0..1)
Regions:  {"op":"addNoteRegion","track":"t1","start":0,"length":8,"name":"Theme","notes":[{"pitch":"E4","start":0,"length":1,"velocity":90}]}
          {"op":"setRegion","region":"r1","start":8,"length":8,"mute":false,"track":"t2"}   {"op":"removeRegion","region":"r1"}
Notes:    {"op":"addNotes","region":"r1","notes":[{"pitch":64,"start":2.5,"length":0.5,"velocity":70}]}
          {"op":"setNotes","region":"r1","notes":[{"id":"n3","velocity":40,"startOffset":-0.02}]}   (change fields of existing notes)
          {"op":"removeNotes","region":"r1","notes":["n3","n4"]}
          {"op":"replaceNotes","region":"r1","notes":[…]}   (replaces everything in the region)
          A note has WRITTEN start/length (what the score shows; keep them on the rhythmic grid) and PLAYED
          velocity (1..127), startOffset and lengthOffset (in quarters; small values). To make a line sound human,
          change velocity and the offsets, not start.
Lines:    {"op":"setLine","track":"t1","target":{"kind":"param","slot":"s1","param":"<param id>"},"points":[{"at":0,"value":0.2},{"at":16,"value":0.9}]}
          targets: {"kind":"volume"} (dB)  {"kind":"pan"} (-1..1)  {"kind":"param",…} (0..1)  {"kind":"controller","controller":1} (0..127)
          "points":[] removes the line.
Skills:   {"op":"placeSkill","track":"t1","start":0,"length":16,"skill":"<name>","values":{…},"material":["r2"]}   (skills from list_skills)
          {"op":"setSkill","region":"r4","values":{"density":5},"curves":{"density":[{"at":0,"value":2},{"at":1,"value":8}]}}
            (a curve makes a number control follow a line over the region: "at" 0 = region start, 1 = region end; null removes it)
          {"op":"detachSkill","region":"r4"}   {"op":"relinkSkill","region":"r4"}
          The notes of a skill region are written by the skill: change its values, not its notes. Detach it to edit notes by hand.
`.trim();

export const TOOLS: ToolSpec[] = [
  {
    name: 'get_project',
    description:
      'The piece as it is now: tempo, meter, loop, each track with its plugins, lines and regions (id, start, length, what made it), and what the person is doing (selection, playhead, the open region, the armed track). Call it before you change anything, and again whenever the person may have changed something.',
    input: obj({}),
  },
  {
    name: 'get_region',
    description:
      'Everything in one region. For notes: one line per note (id, pitch, start, length, velocity, offsets), ordered by start. For a skill region also the skill, its values and curves. For audio: the file and gain.',
    input: obj({ region: { type: 'string' } }, ['region']),
  },
  {
    name: 'apply_ops',
    description: `Changes the piece. All ops apply together or none do; together they are one step the person can undo. The person sees and hears the change at once. On failure nothing changed: read the message, fix the ops and send them again.\n\n${OPS_REFERENCE}`,
    input: obj(
      {
        ops: { type: 'array', items: { type: 'object' }, minItems: 1 },
        label: {
          type: 'string',
          description: 'What this step is, for the history: "Add a bass line".',
        },
      },
      ['ops', 'label'],
    ),
  },
  {
    name: 'transport',
    description:
      'Plays, stops, or moves the playhead, as the person would. Changing the loop is an op (setProject).',
    input: obj(
      {
        action: { enum: ['play', 'stop', 'seek'] },
        at: { type: 'number', description: 'For seek: quarter notes from the start.' },
      },
      ['action'],
    ),
  },
  {
    name: 'set_focus',
    description:
      'Points the screen at something, as the person would by clicking: opens a region in the editor, selects regions or tracks, arms a track for the MIDI keyboard.',
    input: obj({
      region: { type: ['string', 'null'] },
      selectRegions: { type: 'array', items: { type: 'string' } },
      selectTracks: { type: 'array', items: { type: 'string' } },
      armTrack: { type: ['string', 'null'] },
    }),
  },
  {
    name: 'list_plugins',
    description:
      'The instruments and effects installed on this computer, to put on a track with setInstrument or addEffect. `search` narrows by name or vendor.',
    input: obj({ search: { type: 'string' } }),
  },
  {
    name: 'get_plugin_params',
    description:
      "A loaded plugin's parameters: id, name, value now (0..1) and how the plugin shows it. Use the ids with setPlugin (set a value) and setLine (move it over time).",
    input: obj({ slot: { type: 'string' } }, ['slot']),
  },
  {
    name: 'listen',
    description:
      'You cannot hear, so this measures: it plays a range through the real instruments faster than real time and returns the peak level (0 dB or more clips), the average level and the length. `tracks` limits it to some tracks. Use it after changing levels or layering sounds.',
    input: obj(
      {
        start: { type: 'number' },
        length: { type: 'number' },
        tracks: { type: 'array', items: { type: 'string' } },
      },
      ['start', 'length'],
    ),
  },
  {
    name: 'search_samples',
    description:
      'Search the sample library by words, exact BPM, musical key, or kind. Returns catalog IDs and metadata, including length in quarter notes at the current project tempo. Use an ID with place_sample.',
    input: obj({
      query: { type: 'string' },
      bpm: { type: 'number', exclusiveMinimum: 0 },
      key: { type: 'string' },
      kind: { type: 'string' },
    }),
  },
  {
    name: 'place_sample',
    description:
      'Place a catalog sample on an existing track as one undoable audio region. Use the ID from search_samples and the track ID from get_project.',
    input: obj(
      {
        id: { type: 'string' },
        track: { type: 'string' },
        start: {
          type: 'number',
          minimum: 0,
          description: 'Quarter notes from the start of the piece.',
        },
      },
      ['id', 'track', 'start'],
    ),
  },
  {
    name: 'list_skills',
    description:
      'The skills in the library: reusable musical ideas the person and you have made. For each: its name, what the idea is, and its controls (kind, range, default, what each decides). Prefer placing or adjusting a skill to writing notes one by one when a skill holds the idea.',
    input: obj({}),
  },
  {
    name: 'skill_guide',
    description:
      'Read this before you create or change a skill. It describes the skill folder, the kit API and the authoring rules. You may import kit and use relative paths to modules bundled in the same skill folder. External packages are unavailable. Write the files with your file tools. The app rebuilds the skill when its files change.',
    input: obj({}),
  },
  {
    name: 'try_skill',
    description:
      'Builds a skill and runs its rule once without touching the piece, so you can check your work: build or run errors, or a summary of what came out (how many notes, the range of pitches, the first notes). Call it after every change to a skill, before you place it.',
    input: obj(
      {
        skill: { type: 'string' },
        values: { type: 'object' },
        length: { type: 'number', description: 'Length to fill, in quarter notes. Default 16.' },
        seed: { type: 'number' },
      },
      ['skill'],
    ),
  },
];

export type ToolName =
  | 'get_project'
  | 'get_region'
  | 'apply_ops'
  | 'transport'
  | 'set_focus'
  | 'list_plugins'
  | 'get_plugin_params'
  | 'listen'
  | 'search_samples'
  | 'place_sample'
  | 'list_skills'
  | 'skill_guide'
  | 'try_skill';

/** One tool call from an AI. `agent` names which AI ("codex", "voice", …): it becomes the Author of the ops. */
export interface ToolCall {
  name: string;
  input: unknown;
  agent: string;
}

/** src/ai/handlers.ts exports `createToolHandlers(deps)` returning this. */
export type RunTool = (call: ToolCall) => Promise<ToolResult>;
