// Capture one pass of MIDI input. The score follows the song grid, while playback
// recovers the original key-down time, duration and velocity from the note offsets.
import type { NewNote, Op, Transaction } from '../core/ops.ts';
import {
  PPQ,
  type ControllerEvent,
  type Loop,
  type NoteRegion,
  type Project,
  type Ticks,
  type TrackId,
} from '../core/schema.ts';
import type { EngineEvent } from '../engine/protocol.ts';

type MidiInput = Extract<EngineEvent, { ev: 'midiIn' }>;
interface PlayedNote {
  pitch: number;
  velocity: number;
  start: Ticks;
  end?: Ticks;
}

export function createRecording(
  track: TrackId,
  start: Ticks,
  getLoop: () => Loop,
  grid: Ticks = PPQ / 4,
) {
  let passStart = Math.round(start);
  let latestTick = passStart;
  const previous = { position: passStart, midi: passStart };
  const played: PlayedNote[] = [];
  const held = new Map<number, PlayedNote[]>();
  const controllers: ControllerEvent[] = [];

  function advance(ticks: Ticks, source: 'midi' | 'position') {
    const at = Math.round(ticks);
    const loop = getLoop();
    // MIDI is timestamped on input and delivered separately from transport updates.
    // A slightly older MIDI event after a position report can belong to the same pass.
    if (loop.enabled && (at < previous[source] || latestTick - at > loop.length / 2)) {
      passStart = loop.start;
      previous.midi = previous.position = latestTick = passStart;
      played.length = 0;
      controllers.length = 0;
      held.clear();
    }
    previous[source] = at;
    latestTick = Math.max(latestTick, at);
    return at;
  }

  function midi({ track: source, ticks, message }: MidiInput) {
    if (source !== track || ticks === null) return;
    const at = advance(ticks, 'midi');
    if (message.type === 'controller') {
      if (message.controller === 64) {
        controllers.push({ at, controller: 64, value: message.value });
      }
    } else if (message.type === 'noteOn' && message.velocity > 0) {
      const note = { pitch: message.pitch, velocity: message.velocity, start: at };
      played.push(note);
      const keys = held.get(note.pitch) ?? [];
      keys.push(note);
      held.set(note.pitch, keys);
    } else {
      // The protocol combines MIDI channels. Match overlapping presses of one pitch in order.
      const note = held.get(message.pitch)?.shift();
      if (note) note.end = at;
    }
  }

  function finish(project: Project, stop: Ticks): Transaction | null {
    advance(stop, 'position');
    const lane = project.tracks.find((item) => item.id === track);
    if (!lane || (!played.length && !controllers.length)) return null;

    const snap = (tick: Ticks) => Math.round(tick / grid) * grid;
    let first = Infinity;
    let end = -Infinity;
    const notes: NewNote[] = played.map((note) => {
      const written = snap(note.start);
      const duration = Math.max(1, (note.end ?? latestTick) - note.start);
      const length = Math.max(grid, snap(duration));
      first = Math.min(first, written);
      // Both the written note and its performance must fit, or the plan clips its tail.
      end = Math.max(end, written + length, note.start + duration);
      return {
        pitch: note.pitch,
        velocity: note.velocity,
        start: written,
        length,
        startOffset: note.start - written,
        lengthOffset: duration - length,
      };
    });
    for (const event of controllers) {
      first = Math.min(first, event.at);
      end = Math.max(end, event.at + 1);
    }

    const region = lane.regions.find(
      (item): item is NoteRegion =>
        item.kind === 'notes' &&
        item.source.kind === 'manual' &&
        item.start < Math.max(latestTick, passStart + 1) &&
        item.start + item.length > passStart,
    );
    const origin = Math.min(region?.start ?? Math.floor(passStart / grid) * grid, first);
    for (const note of notes) note.start -= origin;
    const ops: Op[] = [];
    if (region) {
      const shift = region.start - origin;
      const length = Math.max(end, region.start + region.length) - origin;
      if (shift || length !== region.length)
        ops.push({ op: 'setRegion', region: region.id, start: origin, length });
      // Expanding to the left changes local coordinates. Keep existing music at its song time.
      if (shift && region.notes.length) {
        ops.push({
          op: 'setNotes',
          region: region.id,
          notes: region.notes.map((note) => ({ id: note.id, start: note.start + shift })),
        });
      }
      if (notes.length) ops.push({ op: 'addNotes', region: region.id, notes });
    } else {
      const length = Math.max(end, latestTick) - origin;
      ops.push({ op: 'addNoteRegion', track, start: origin, length, notes });
    }
    if (controllers.length || (region?.start !== origin && region?.controllers.length)) {
      // This transaction creates at most one region, always before writing its controllers.
      ops.push({
        op: 'setControllers',
        region: region?.id ?? `r${project.nextId.r ?? 1}`,
        controllers: [
          ...(region?.controllers.map((event) => ({
            ...event,
            at: event.at + region.start - origin,
          })) ?? []),
          ...controllers.map((event) => ({ ...event, at: event.at - origin })),
        ].sort((a, b) => a.at - b.at),
      });
    }
    return { author: { kind: 'engine' }, label: 'Record', ops };
  }

  return { position: (tick: Ticks) => advance(tick, 'position'), midi, finish };
}
