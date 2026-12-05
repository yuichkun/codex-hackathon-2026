// Owns the live project and session. History keeps the snapshots on either side of each
// user-visible edit so undo and redo can restore skill output along with its source.
import { apply } from './apply.ts';
import type { HistoryStep, Store, StoreChange, Transaction } from './ops.ts';
import {
  emptyProject,
  emptySession,
  type NoteRegion,
  type Project,
  type Selection,
} from './schema.ts';
import { surroundingNotes } from './surroundings.ts';

function noteRegion(project: Project, id: string): NoteRegion | undefined {
  for (const track of project.tracks) {
    const region = track.regions.find((item) => item.id === id);
    if (region?.kind === 'notes') return region;
  }
}

// A direct skill edit can still be waiting for its first output when the meter changes.
// Remember the inputs of each written notes/controllers pair, including across undo and redo.
type MatchesInputs = (project: Project, region: NoteRegion | undefined) => boolean;
type GeneratedInputs = WeakMap<
  NoteRegion['notes'],
  WeakMap<NoteRegion['controllers'], MatchesInputs>
>;

function matchSkillInputs(project: Project, { source, length }: NoteRegion): MatchesInputs {
  const material =
    source.kind === 'skill' ? source.material.map((id) => noteRegion(project, id)) : [];
  return (snapshot, region) =>
    region?.source === source &&
    region.length === length &&
    material.every((input) => {
      if (!input) return true;
      const other = noteRegion(snapshot, input.id);
      return other?.notes === input.notes && other.controllers === input.controllers;
    });
}

// apply shares unchanged source and content arrays between snapshots. Copy the output
// once, with its allocated IDs, across unrelated edits on both sides of the undo cursor.
function updateSkillHistory(
  snapshots: Project[],
  position: number,
  regionId: string,
  result: Project,
  loaded: Project,
  generatedInputs: GeneratedInputs,
): number {
  const current = snapshots[position]!;
  const previous = noteRegion(current, regionId);
  const output = noteRegion(result, regionId);
  if (!previous || previous.source.kind !== 'skill' || !output) return position;
  const track = current.tracks.find((candidate) => candidate.regions.includes(previous))!;
  const surroundings = JSON.stringify(surroundingNotes(current, track.id, previous));
  const matchesInputs = matchSkillInputs(current, previous);
  const previousInputs = generatedInputs.get(previous.notes)?.get(previous.controllers);
  const inputsAlreadyRendered = previousInputs
    ? previousInputs(current, previous)
    : matchesInputs(loaded, noteRegion(loaded, regionId));

  const update = (index: number): boolean => {
    const snapshot = snapshots[index];
    if (!snapshot) return false;
    // The first output belongs to the pending input edit. Subsequent output can belong to the meter.
    if (
      inputsAlreadyRendered &&
      (snapshot.meter.numerator !== current.meter.numerator ||
        snapshot.meter.denominator !== current.meter.denominator)
    )
      return false;
    const region = noteRegion(snapshot, regionId);
    if (
      !region ||
      !matchesInputs(snapshot, region) ||
      region.notes !== previous.notes ||
      region.controllers !== previous.controllers
    )
      return false;
    // A surrounding edit owns the new output. Unrelated edits still share its exact note IDs.
    const sameTrack = snapshot.tracks.find((candidate) => candidate.id === track.id);
    if (
      !sameTrack?.regions.includes(region) ||
      JSON.stringify(surroundingNotes(snapshot, track.id, region)) !== surroundings
    )
      return false;
    const replacement = { ...region, notes: output.notes, controllers: output.controllers };
    snapshots[index] = {
      ...snapshot,
      tracks: snapshot.tracks.map((track) =>
        track === sameTrack
          ? {
              ...track,
              regions: track.regions.map((item) => (item === region ? replacement : item)),
            }
          : track,
      ),
    };
    return true;
  };

  let first = position;
  while (update(first - 1)) first--;
  for (let next = position + 1; next < snapshots.length; next++) {
    if (!update(next)) break;
  }
  const byControllers =
    generatedInputs.get(output.notes) ?? new WeakMap<NoteRegion['controllers'], MatchesInputs>();
  byControllers.set(output.controllers, matchesInputs);
  generatedInputs.set(output.notes, byControllers);
  return first;
}

function labelFor(tx: Transaction): string {
  if (tx.label !== undefined) return tx.label;
  const first = tx.ops[0];
  if (!first || tx.ops.length !== 1) return 'Edit project';
  const words = first.op.replace(/[A-Z]/g, (letter) => ' ' + letter.toLowerCase());
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// These schema values are plain JSON. Reading through proxies also detaches reactive inputs
// before they enter history or cross the worker boundary.
function copyJson<T extends Project | Selection>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createStore(initial?: Project): Store {
  let project = initial === undefined ? emptyProject() : copyJson(initial);
  let loaded = project;
  const generatedInputs: GeneratedInputs = new WeakMap();
  let session = emptySession();
  // snapshots[i] is the project after the first i user-visible steps.
  const snapshots = [project];
  const steps: HistoryStep[] = [];
  let position = 0;
  let nextStepId = 1;
  let gesture: string | undefined;
  const listeners = new Set<(change: StoreChange) => void>();
  const pending: StoreChange[] = [];

  function notify(change: StoreChange) {
    pending.push(change);
    // A skill listener can commit its output while handling the triggering edit. Every
    // listener must receive that edit before it receives the generated notes.
    if (pending.length > 1) return;
    try {
      for (const event of pending) {
        const subscribers = [...listeners];
        for (const listener of subscribers) {
          try {
            listener(event);
          } catch (error) {
            // An observer failure cannot roll back a committed transaction.
            console.error('Store subscriber failed', error);
          }
        }
      }
    } finally {
      pending.length = 0;
    }
  }

  function restore(snapshot: Project, step: HistoryStep, undone: boolean) {
    // The piece travels through history, but issued IDs stay reserved, including on a new branch.
    project = { ...snapshot, nextId: project.nextId };
    gesture = undefined;
    notify({ kind: 'project', project, step, undone });
  }

  return {
    get project() {
      return project;
    },
    get session() {
      return session;
    },
    get history() {
      return steps.slice(0, position);
    },
    commit(tx) {
      const result = apply(project, tx);
      if (!result.ok) return result;

      let owner = position;
      const author = tx.author;
      if (
        tx.derived &&
        author.kind === 'skill' &&
        tx.ops.every(
          (op) =>
            (op.op === 'replaceNotes' ||
              op.op === 'setControllers' ||
              op.op === 'setNotes' ||
              op.op === 'addNotes' ||
              op.op === 'removeNotes') &&
            op.region === author.region,
        )
      ) {
        owner = updateSkillHistory(
          snapshots,
          position,
          author.region,
          result.project,
          loaded,
          generatedInputs,
        );
      } else {
        steps.length = position;
        snapshots.length = position + 1;
        const continuesGesture = tx.gesture !== undefined && tx.gesture === gesture;
        if (!tx.derived && !continuesGesture) {
          steps.push({
            id: nextStepId++,
            author: { ...author },
            label: labelFor(tx),
            at: Date.now(),
          });
          position++;
          owner = position;
        }
      }
      if (!tx.derived) gesture = tx.gesture;
      project = result.project;
      snapshots[position] = project;
      notify({ kind: 'project', project, step: steps[owner - 1] ?? null });
      return result;
    },
    undo() {
      const step = steps[position - 1];
      if (!step) return false;
      position--;
      restore(snapshots[position]!, step, true);
      return true;
    },
    redo() {
      const step = steps[position];
      if (!step) return false;
      position++;
      restore(snapshots[position]!, step, false);
      return true;
    },
    load(replacement) {
      project = copyJson(replacement);
      loaded = project;
      steps.length = 0;
      snapshots.length = 1;
      snapshots[0] = project;
      position = 0;
      gesture = undefined;
      notify({ kind: 'project', project, step: null });
    },
    setSession(patch) {
      const selection =
        patch.selection === undefined ? session.selection : copyJson(patch.selection);
      session = { ...session, ...patch, selection };
      notify({ kind: 'session', session });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
