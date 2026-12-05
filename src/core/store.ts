// Owns the live project and session. History keeps the snapshots on either side of each
// user-visible edit so undo and redo can restore skill output along with its source.
import { apply } from './apply.ts';
import type { HistoryStep, Store, StoreChange, Transaction } from './ops.ts';
import { emptyProject, emptySession, type Project, type Selection } from './schema.ts';

interface Entry {
  step: HistoryStep;
  before: Project;
  after: Project;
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
  let session = emptySession();
  const steps: Entry[] = [];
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
      return steps.slice(0, position).map((entry) => entry.step);
    },
    commit(tx) {
      const result = apply(project, tx);
      if (!result.ok) return result;

      steps.length = position;
      const previous = steps[position - 1];
      const continuesGesture = tx.gesture !== undefined && tx.gesture === gesture;
      let step = previous?.step ?? null;
      if (tx.derived || continuesGesture) {
        // Derived content on a freshly loaded project belongs to its initial state.
        if (previous) previous.after = result.project;
      } else {
        step = { id: nextStepId++, author: { ...tx.author }, label: labelFor(tx), at: Date.now() };
        steps.push({ step, before: project, after: result.project });
        position++;
      }
      if (!tx.derived) gesture = tx.gesture;
      project = result.project;
      notify({ kind: 'project', project, step });
      return result;
    },
    undo() {
      const entry = steps[position - 1];
      if (!entry) return false;
      position--;
      restore(entry.before, entry.step, true);
      return true;
    },
    redo() {
      const entry = steps[position];
      if (!entry) return false;
      position++;
      restore(entry.after, entry.step, false);
      return true;
    },
    load(replacement) {
      project = copyJson(replacement);
      steps.length = 0;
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
