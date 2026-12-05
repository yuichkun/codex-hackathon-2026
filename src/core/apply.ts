// Applies one transaction to a private draft. Tracks, regions and their contents are
// replaced only when edited so snapshots can share untouched music with the undo history.
import type { Apply, Author, NewNote, NotePatch, Op, OpError } from './ops.ts';
import type {
  ControllerEvent,
  ControlValue,
  LineTarget,
  Note,
  NoteRegion,
  PluginRef,
  PluginSlot,
  Project,
  Region,
  RegionSource,
  SkillSource,
  Track,
} from './schema.ts';
import { secondsToTicks } from './time.ts';

class OperationError extends Error {
  readonly code: OpError['code'];

  constructor(code: OpError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

function reject(code: OpError['code'], message: string): never {
  throw new OperationError(code, message);
}

function numeric(
  value: number,
  field: string,
  min = -Infinity,
  max = Infinity,
  integer = false,
): number {
  if (
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isSafeInteger(value))
  ) {
    const range = [
      Number.isFinite(min) ? `at least ${min}` : '',
      Number.isFinite(max) ? `at most ${max}` : '',
    ]
      .filter(Boolean)
      .join(' and ');
    reject(
      'invalid',
      `Set ${field} to a finite ${integer ? 'integer' : 'number'}${range ? ' ' + range : ''}.`,
    );
  }
  return value;
}

function ticks(value: number, field: string, min = -Infinity): number {
  return numeric(value, field, min, Infinity, true);
}

function textValue(value: string, field: string): string {
  if (typeof value !== 'string') reject('invalid', `Supply ${field} as a string.`);
  return value;
}

function flag(value: boolean, field: string): boolean {
  if (typeof value !== 'boolean') reject('invalid', `Set ${field} to true or false.`);
  return value;
}

function nextId(project: Project, prefix: 't' | 'r' | 'n' | 's'): string {
  const n = project.nextId[prefix] ?? 1;
  project.nextId[prefix] = n + 1;
  return prefix + n;
}

function findTrack(project: Project, id: string): Track {
  return (
    project.tracks.find((track) => track.id === id) ??
    reject('not_found', `Track ${id} does not exist, so choose a track from the project.`)
  );
}

function findRegion(project: Project, id: string): { track: Track; region: Region } {
  for (const track of project.tracks) {
    const region = track.regions.find((item) => item.id === id);
    if (region) return { track, region };
  }
  return reject('not_found', `Region ${id} does not exist, so choose a region from the project.`);
}

function findSlot(track: Track, id: string): PluginSlot {
  if (track.instrument && track.instrument.id === id) return track.instrument;
  return (
    track.effects.find((slot) => slot.id === id) ??
    reject('not_found', `Choose a plugin slot on track ${track.id} in place of ${id}.`)
  );
}

// The tracks array belongs to this transaction, but its previous members can be shared.
function editTrack(project: Project, id: string): Track {
  const previous = findTrack(project, id);
  const track = { ...previous };
  project.tracks[project.tracks.indexOf(previous)] = track;
  return track;
}

function replaceRegion(project: Project, track: Track, region: Region): void {
  editTrack(project, track.id).regions = track.regions.map((item) =>
    item.id === region.id ? region : item,
  );
}

function cleanMaterial(source: RegionSource, removed: Set<string>): RegionSource {
  const skill = source.kind === 'manual' ? source.origin : source;
  if (skill?.kind !== 'skill' || !skill.material.some((id) => removed.has(id))) return source;
  const updated = { ...skill, material: skill.material.filter((id) => !removed.has(id)) };
  return source.kind === 'manual' ? { ...source, origin: updated } : updated;
}

function removeMaterial(project: Project, removed: Set<string>): void {
  for (const track of project.tracks) {
    let regions: Region[] | undefined;
    for (const [index, region] of track.regions.entries()) {
      const source = cleanMaterial(region.source, removed);
      if (source === region.source) continue;
      regions ??= [...track.regions];
      regions[index] = { ...region, source };
    }
    if (regions) editTrack(project, track.id).regions = regions;
  }
}

function setProject(project: Project, op: Extract<Op, { op: 'setProject' }>): void {
  if (op.name !== undefined) project.name = textValue(op.name, 'project name');
  if (op.tempoBpm !== undefined) project.tempoBpm = numeric(op.tempoBpm, 'tempoBpm', 20, 400);
  if (op.bars !== undefined) project.bars = numeric(op.bars, 'bars', 1, Infinity, true);
  if (op.meter !== undefined) {
    numeric(op.meter.numerator, 'meter numerator', 1, 32, true);
    if (![2, 4, 8, 16].includes(op.meter.denominator))
      reject('invalid', 'Use 2, 4, 8 or 16 as the meter denominator.');
    project.meter = { numerator: op.meter.numerator, denominator: op.meter.denominator };
  }
  if (op.loop !== undefined) {
    if (op.loop === null || typeof op.loop !== 'object' || Array.isArray(op.loop))
      reject('invalid', 'Supply the loop as an object with enabled, start or length.');
    const {
      enabled = project.loop.enabled,
      start = project.loop.start,
      length = project.loop.length,
    } = op.loop;
    project.loop = {
      enabled: flag(enabled, 'loop enabled'),
      start: ticks(start, 'loop start', 0),
      length: ticks(length, 'loop length', 1),
    };
  }
}

function indexAt(value: number, max: number): number {
  return numeric(value, 'index', 0, max, true);
}

type TrackOp = Extract<Op, { op: 'addTrack' | 'setTrack' | 'removeTrack' }>;

function applyTrack(project: Project, op: TrackOp): string | null {
  if (op.op === 'addTrack') {
    const { index = project.tracks.length } = op;
    indexAt(index, project.tracks.length);
    const id = nextId(project, 't');
    project.tracks.splice(index, 0, {
      id,
      name: op.name === undefined ? `Track ${id.slice(1)}` : textValue(op.name, 'track name'),
      instrument: null,
      effects: [],
      volumeDb: 0,
      pan: 0,
      mute: false,
      solo: false,
      regions: [],
      lines: [],
    });
    return id;
  }
  const track = editTrack(project, op.track);
  if (op.op === 'removeTrack') {
    project.tracks.splice(project.tracks.indexOf(track), 1);
    removeMaterial(project, new Set(track.regions.map((region) => region.id)));
  } else {
    if (op.name !== undefined) track.name = textValue(op.name, 'track name');
    if (op.mute !== undefined) track.mute = flag(op.mute, 'track mute');
    if (op.solo !== undefined) track.solo = flag(op.solo, 'track solo');
    if (op.volumeDb !== undefined) track.volumeDb = numeric(op.volumeDb, 'volumeDb', -60, 12);
    if (op.pan !== undefined) track.pan = numeric(op.pan, 'pan', -1, 1);
    if (op.index !== undefined) {
      const index = indexAt(op.index, project.tracks.length - 1);
      project.tracks.splice(project.tracks.indexOf(track), 1);
      project.tracks.splice(index, 0, track);
    }
  }
  return null;
}

function newSlot(project: Project, plugin: PluginRef): PluginSlot {
  if (
    !plugin ||
    !['AU', 'VST3'].includes(plugin.format) ||
    typeof plugin.uid !== 'string' ||
    !plugin.uid ||
    typeof plugin.name !== 'string'
  ) {
    reject('invalid', 'Choose an AU or VST3 plugin with a uid and name from the plugin list.');
  }
  const { format, uid, name, vendor } = plugin;
  const ref = {
    format,
    uid,
    name,
    ...(vendor === undefined ? {} : { vendor: textValue(vendor, 'plugin vendor') }),
  };
  return { id: nextId(project, 's'), plugin: ref, bypass: false, params: {} };
}

function removeSlotLines(track: Track, id: string): void {
  track.lines = track.lines.filter(({ target }) => target.kind !== 'param' || target.slot !== id);
}

type PluginOp = Extract<Op, { op: 'setInstrument' | 'addEffect' | 'removeEffect' | 'setPlugin' }>;

function applyPlugin(project: Project, op: PluginOp): string | null {
  const track = editTrack(project, op.track);
  switch (op.op) {
    case 'setInstrument': {
      if (track.instrument) removeSlotLines(track, track.instrument.id);
      track.instrument = op.plugin === null ? null : newSlot(project, op.plugin);
      return track.instrument?.id ?? null;
    }
    case 'addEffect': {
      const { index = track.effects.length } = op;
      indexAt(index, track.effects.length);
      const slot = newSlot(project, op.plugin);
      track.effects = track.effects.toSpliced(index, 0, slot);
      return slot.id;
    }
    case 'removeEffect': {
      const index = track.effects.findIndex((slot) => slot.id === op.slot);
      if (index < 0)
        reject('not_found', `Choose an effect slot on track ${track.id} in place of ${op.slot}.`);
      track.effects = track.effects.toSpliced(index, 1);
      removeSlotLines(track, op.slot);
      return null;
    }
    case 'setPlugin': {
      const existing = findSlot(track, op.slot);
      const slot = { ...existing };
      if (op.params !== undefined) {
        if (op.params === null || typeof op.params !== 'object' || Array.isArray(op.params))
          reject(
            'invalid',
            'Supply plugin parameters as an object mapping parameter IDs to values.',
          );
        for (const [param, value] of Object.entries(op.params))
          numeric(value, `parameter ${param}`, 0, 1);
        slot.params = { ...slot.params, ...op.params };
      }
      if (op.state !== undefined) slot.state = textValue(op.state, 'plugin state');
      if (op.bypass !== undefined) slot.bypass = flag(op.bypass, 'plugin bypass');
      if (existing === track.instrument) track.instrument = slot;
      else track.effects = track.effects.map((item) => (item.id === slot.id ? slot : item));
      return null;
    }
  }
}

function sameTarget(a: LineTarget, b: LineTarget): boolean {
  if (a.kind === 'param') return b.kind === 'param' && a.slot === b.slot && a.param === b.param;
  if (a.kind === 'controller') return b.kind === 'controller' && a.controller === b.controller;
  return a.kind === b.kind;
}

function setLine(project: Project, op: Extract<Op, { op: 'setLine' }>): void {
  const track = editTrack(project, op.track);
  const target = op.target;
  let min: number;
  let max: number;
  switch (target.kind) {
    case 'param':
      findSlot(track, target.slot);
      textValue(target.param, 'parameter ID');
      min = 0;
      max = 1;
      break;
    case 'controller':
      numeric(target.controller, 'MIDI controller', 0, 127, true);
      min = 0;
      max = 127;
      break;
    case 'volume':
      min = -60;
      max = 12;
      break;
    case 'pan':
      min = -1;
      max = 1;
      break;
    default:
      return reject('invalid', 'Choose a volume, pan, param or controller line target.');
  }
  if (!Array.isArray(op.points)) reject('invalid', 'Supply automation as a list of points.');
  const points = Array.from(op.points, (point) => {
    ticks(point.at, 'line position', 0);
    numeric(point.value, `${target.kind} line value`, min, max);
    if (point.shape !== undefined && point.shape !== 'linear' && point.shape !== 'step') {
      reject('invalid', 'Use linear or step for the line point shape.');
    }
    return { ...point };
  }).sort((a, b) => a.at - b.at);
  track.lines = track.lines.filter((line) => !sameTarget(line.target, target));
  if (points.length) track.lines.push({ target: { ...target }, points });
}

function validateNote(note: Note, regionLength: number): Note {
  numeric(note.pitch, 'Note pitch', 0, 127, true);
  numeric(note.velocity, 'Note velocity', 1, 127, true);
  ticks(note.start, 'Written note start', 0);
  ticks(note.length, 'Written note length', 1);
  ticks(note.startOffset, 'Note start offset');
  ticks(note.lengthOffset, 'Note length offset');
  if (note.start + note.length > regionLength) {
    reject('invalid', 'Move or shorten the written note so that it ends within the region.');
  }
  if (note.spelling !== undefined && typeof note.spelling !== 'string') {
    reject('invalid', 'Use a string for the note spelling or omit it.');
  }
  return note;
}

function newNotes(project: Project, notes: NewNote[], length: number): Note[] {
  if (!Array.isArray(notes)) reject('invalid', 'Supply the new notes as a list.');
  return Array.from(
    notes,
    ({
      pitch,
      start,
      length: writtenLength,
      velocity = 80,
      startOffset = 0,
      lengthOffset = 0,
      spelling,
    }) =>
      validateNote(
        {
          id: nextId(project, 'n'),
          pitch,
          start,
          length: writtenLength,
          velocity,
          startOffset,
          lengthOffset,
          ...(spelling === undefined ? {} : { spelling }),
        },
        length,
      ),
  );
}

function patchNote(note: Note, patch: NotePatch, length: number): Note {
  const changed = { ...note };
  for (const key of [
    'pitch',
    'start',
    'length',
    'velocity',
    'startOffset',
    'lengthOffset',
  ] as const) {
    if (patch[key] !== undefined) changed[key] = patch[key];
  }
  if (patch.spelling === null) delete changed.spelling;
  else if (patch.spelling !== undefined) changed.spelling = patch.spelling;
  return validateNote(changed, length);
}

function copyControllers(events: ControllerEvent[], regionLength: number): ControllerEvent[] {
  if (!Array.isArray(events)) reject('invalid', 'Supply MIDI controllers as a list of events.');
  return Array.from(events, ({ at, controller, value }) => ({
    at: numeric(at, 'Controller position', 0, regionLength - 1, true),
    controller: numeric(controller, 'MIDI controller number', 0, 127, true),
    value: numeric(value, 'MIDI controller value', 0, 127, true),
  }));
}

function editNotes(
  project: Project,
  region: Region,
  op: Extract<
    Op,
    { op: 'addNotes' | 'removeNotes' | 'setNotes' | 'replaceNotes' | 'setControllers' }
  >,
  author: Author,
): NoteRegion {
  if (region.kind !== 'notes') {
    reject('conflict', 'Choose a note region to edit notes or MIDI controllers.');
  }
  if (region.source.kind === 'skill' && (author.kind !== 'skill' || author.region !== region.id)) {
    reject(
      'conflict',
      'This region is generated by a skill, so detach the region to edit its notes.',
    );
  }
  switch (op.op) {
    case 'addNotes':
      return { ...region, notes: [...region.notes, ...newNotes(project, op.notes, region.length)] };
    case 'replaceNotes': {
      const { slices: _previous, ...rest } = region;
      const slices = (op.slices ?? [])
        .filter(
          (slice) =>
            Number.isFinite(slice.at) &&
            Number.isFinite(slice.length) &&
            slice.length > 0 &&
            slice.at >= 0 &&
            slice.at < region.length,
        )
        .map((slice) => ({
          audio: { file: slice.audio.file, durationSec: slice.audio.durationSec },
          at: Math.round(slice.at),
          length: Math.max(1, Math.round(slice.length)),
          offsetSec: Number.isFinite(slice.offsetSec) ? Math.max(0, slice.offsetSec) : 0,
          gainDb: Number.isFinite(slice.gainDb) ? slice.gainDb : 0,
        }));
      return {
        ...rest,
        notes: newNotes(project, op.notes, region.length),
        controllers: copyControllers(
          op.controllers === undefined ? [] : op.controllers,
          region.length,
        ),
        ...(slices.length > 0 && { slices }),
      };
    }
    case 'setControllers':
      return { ...region, controllers: copyControllers(op.controllers, region.length) };
    case 'removeNotes':
    case 'setNotes': {
      if (!Array.isArray(op.notes)) reject('invalid', 'Supply the notes to edit as a list.');
      const notes = new Map(region.notes.map((note) => [note.id, note]));
      const getNote = (id: string): Note =>
        notes.get(id) ??
        reject('not_found', `Choose an existing note in region ${region.id} instead of "${id}".`);
      if (op.op === 'removeNotes') {
        for (const id of new Set(op.notes)) {
          getNote(id);
          notes.delete(id);
        }
      } else {
        for (const patch of op.notes) {
          notes.set(patch.id, patchNote(getNote(patch.id), patch, region.length));
        }
      }
      return { ...region, notes: [...notes.values()] };
    }
  }
}

function skillMaterial(project: Project, ids: string[]): string[] {
  if (!Array.isArray(ids)) reject('invalid', 'Provide material as a list of region IDs.');
  for (const id of ids) findRegion(project, id);
  return [...ids];
}

function copyControl(name: string, value: unknown): ControlValue {
  if (typeof value === 'number') return numeric(value, `Control "${name}"`);
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const entries: unknown[] = [...value];
    if (entries.every((n): n is number => typeof n === 'number' && Number.isFinite(n)))
      return entries;
    if (
      entries.every(
        (row): row is boolean[] =>
          Array.isArray(row) && [...row].every((v) => typeof v === 'boolean'),
      )
    ) {
      return entries.map((row) => [...row]);
    }
  }
  return reject(
    'invalid',
    `Set control "${name}" to a finite number, string, boolean, number list, or grid of booleans.`,
  );
}

function skillValues(values: SkillSource['values'] = {}): SkillSource['values'] {
  if (values === null || typeof values !== 'object' || Array.isArray(values)) {
    reject('invalid', 'Provide skill values as an object keyed by control name.');
  }
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, copyControl(name, value)]),
  );
}

function buildSkill(
  project: Project,
  op: Extract<Op, { op: 'placeSkill' }>,
  author: Author,
): SkillSource {
  const values = skillValues(op.values);
  return {
    kind: 'skill',
    skill: textValue(op.skill, 'skill folder name'),
    values,
    curves: {},
    touched: author.kind === 'human' ? Object.keys(values) : [],
    material: skillMaterial(project, op.material === undefined ? [] : op.material),
    seed: numeric(op.seed === undefined ? 1 : op.seed, 'Skill seed'),
  };
}

function editCurves(
  current: SkillSource['curves'],
  changes: NonNullable<Extract<Op, { op: 'setSkill' }>['curves']>,
): SkillSource['curves'] {
  if (changes === null || typeof changes !== 'object' || Array.isArray(changes)) {
    reject('invalid', 'Provide skill curves as an object keyed by control name.');
  }
  const curves = new Map(Object.entries(current));
  for (const [name, points] of Object.entries(changes)) {
    if (points === null) {
      curves.delete(name);
      continue;
    }
    if (!Array.isArray(points))
      reject('invalid', `Provide curve "${name}" as a list of points or null to remove it.`);
    const sorted = Array.from(points, (point) => ({
      at: numeric(point?.at, `Position on curve "${name}"`, 0, 1),
      value: numeric(point?.value, `Value on curve "${name}"`),
    })).sort((a, b) => a.at - b.at);
    curves.set(name, sorted);
  }
  return Object.fromEntries(curves);
}

function editSkill(
  project: Project,
  region: Region,
  op: Extract<Op, { op: 'setSkill' | 'detachSkill' | 'relinkSkill' }>,
  author: Author,
): Region {
  const { source } = region;
  if (region.kind !== 'notes') reject('conflict', 'Choose a note region for skill operations.');
  if (op.op === 'relinkSkill') {
    if (source.kind !== 'manual' || !source.origin) {
      return reject('conflict', 'Choose a detached region with a remembered skill to relink it.');
    }
    skillMaterial(project, source.origin.material);
    return { ...region, source: source.origin };
  }
  if (source.kind !== 'skill') return reject('conflict', 'Choose a region linked to a skill.');
  if (op.op === 'detachSkill') return { ...region, source: { kind: 'manual', origin: source } };

  const next = { ...source };
  if (op.skill !== undefined) next.skill = textValue(op.skill, 'skill folder name');
  if (op.values !== undefined) {
    const patch = skillValues(op.values);
    next.values = { ...source.values, ...patch };
    if (author.kind === 'human')
      next.touched = [...new Set([...source.touched, ...Object.keys(patch)])];
  }
  if (op.curves !== undefined) next.curves = editCurves(source.curves, op.curves);
  if (op.material !== undefined) next.material = skillMaterial(project, op.material);
  if (op.seed !== undefined) next.seed = numeric(op.seed, 'Skill seed');
  return { ...region, source: next };
}

type CreateRegionOp = Extract<Op, { op: 'addNoteRegion' | 'placeSkill' | 'addAudioRegion' }>;

function staysInsideProject(path: string): boolean {
  const parts = path.split('/');
  const name = parts.at(-1);
  if (!name || name === '.' || name === '..') return false;
  let depth = 0;
  for (const part of parts) {
    if (part === '..') {
      if (depth === 0) return false;
      depth--;
    } else if (part && part !== '.') {
      depth++;
    }
  }
  return true;
}

function isProjectFile(file: string): boolean {
  if (
    typeof file !== 'string' ||
    file.includes('\0') ||
    /^(?:[\\/]|[a-z]:|file:|[a-z][a-z0-9+.-]*:\/\/)/i.test(file)
  )
    return false;
  // A backslash is a filename character on macOS but a separator on Windows.
  return (
    staysInsideProject(file) &&
    (!file.includes('\\') || staysInsideProject(file.replaceAll('\\', '/')))
  );
}

function createRegion(project: Project, op: CreateRegionOp, author: Author): string {
  const track = editTrack(project, op.track);
  const base = {
    id: nextId(project, 'r'),
    start: ticks(op.start, 'region start', 0),
    mute: false,
    ...(op.name === undefined ? {} : { name: textValue(op.name, 'region name') }),
  };
  let region: Region;
  if (op.op === 'addAudioRegion') {
    if (!isProjectFile(op.audio.file))
      reject(
        'invalid',
        'Choose an audio file inside the project folder and supply its relative path.',
      );
    numeric(op.audio.durationSec, 'audio duration in seconds', 0);
    const {
      length = secondsToTicks(op.audio.durationSec, project.tempoBpm),
      gainDb = 0,
      offsetSec = 0,
    } = op;
    region = {
      ...base,
      kind: 'audio',
      source: { kind: 'manual' },
      length: ticks(length, 'region length', 1),
      audio: { file: op.audio.file, durationSec: op.audio.durationSec },
      gainDb: numeric(gainDb, 'audio gain'),
      offsetSec: numeric(offsetSec, 'audio offset in seconds', 0),
    };
  } else {
    const length = ticks(op.length, 'region length', 1);
    region = {
      ...base,
      kind: 'notes',
      length,
      controllers: [],
      source: op.op === 'placeSkill' ? buildSkill(project, op, author) : { kind: 'manual' },
      notes:
        op.op === 'addNoteRegion'
          ? newNotes(project, op.notes === undefined ? [] : op.notes, length)
          : [],
    };
  }
  track.regions = [...track.regions, region];
  return region.id;
}

function setRegion(project: Project, op: Extract<Op, { op: 'setRegion' }>): void {
  const { track, region } = findRegion(project, op.region);
  const updated = { ...region };
  if (op.start !== undefined) updated.start = ticks(op.start, 'region start', 0);
  if (op.length !== undefined) {
    updated.length = ticks(op.length, 'region length', 1);
    if (updated.kind === 'notes' && updated.length < region.length) {
      const noteFits = (note: Note) => note.start + note.length <= updated.length;
      const controllerFits = (event: ControllerEvent) => event.at < updated.length;
      if (updated.source.kind === 'skill') {
        // The runtime will regenerate this region; keep only the content inside its new range.
        updated.notes = updated.notes.filter(noteFits);
        updated.controllers = updated.controllers.filter(controllerFits);
      } else if (!updated.notes.every(noteFits)) {
        reject(
          'invalid',
          'Move or shorten the written notes before shrinking the region past them.',
        );
      } else if (!updated.controllers.every(controllerFits)) {
        reject('invalid', 'Move or remove MIDI controller events at or beyond the new region end.');
      }
    }
  }
  if (op.name !== undefined) updated.name = textValue(op.name, 'region name');
  if (op.mute !== undefined) updated.mute = flag(op.mute, 'region mute');
  if (op.gainDb !== undefined || op.offsetSec !== undefined) {
    if (updated.kind !== 'audio')
      reject('conflict', 'Choose an audio region to set file offset or gain.');
    if (op.gainDb !== undefined) updated.gainDb = numeric(op.gainDb, 'audio gain');
    if (op.offsetSec !== undefined)
      updated.offsetSec = numeric(op.offsetSec, 'audio offset in seconds', 0);
  }
  if (op.track !== undefined && op.track !== track.id) {
    const dest = editTrack(project, op.track);
    dest.regions = [...dest.regions, updated];
    editTrack(project, track.id).regions = track.regions.filter((item) => item.id !== region.id);
  } else {
    replaceRegion(project, track, updated);
  }
}

function applyOp(project: Project, op: Op, author: Author): string | null {
  switch (op.op) {
    case 'setProject':
      setProject(project, op);
      return null;
    case 'addTrack':
    case 'setTrack':
    case 'removeTrack':
      return applyTrack(project, op);
    case 'setPlugin':
    case 'setInstrument':
    case 'addEffect':
    case 'removeEffect':
      return applyPlugin(project, op);
    case 'addNoteRegion':
    case 'addAudioRegion':
    case 'placeSkill':
      return createRegion(project, op, author);
    case 'setRegion':
      setRegion(project, op);
      return null;
    case 'removeRegion': {
      const { track, region } = findRegion(project, op.region);
      editTrack(project, track.id).regions = track.regions.filter((item) => item.id !== region.id);
      removeMaterial(project, new Set([region.id]));
      return null;
    }
    case 'addNotes':
    case 'replaceNotes':
    case 'removeNotes':
    case 'setNotes':
    case 'setControllers': {
      const { track, region } = findRegion(project, op.region);
      replaceRegion(project, track, editNotes(project, region, op, author));
      return null;
    }
    case 'setLine':
      setLine(project, op);
      return null;
    case 'setSkill':
    case 'detachSkill':
    case 'relinkSkill': {
      const { track, region } = findRegion(project, op.region);
      replaceRegion(project, track, editSkill(project, region, op, author));
      return null;
    }
    default: {
      op satisfies never;
      return reject('invalid', 'Choose an operation from the project operation vocabulary.');
    }
  }
}

export const apply: Apply = (project, tx) => {
  const draft = { ...project, tracks: [...project.tracks], nextId: { ...project.nextId } };
  const created: (string | null)[] = [];
  for (const [index, op] of tx.ops.entries()) {
    try {
      created.push(applyOp(draft, op, tx.author));
    } catch (error) {
      if (error instanceof OperationError)
        return { ok: false, error: { index, code: error.code, message: error.message } };
      if (error instanceof TypeError)
        return {
          ok: false,
          error: {
            index,
            code: 'invalid',
            message: 'Supply the required fields with the types listed for this operation.',
          },
        };
      throw error;
    }
  }
  return { ok: true, project: draft, created };
};
