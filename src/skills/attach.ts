// Keep the library builds and the derived notes of skill regions in sync with the store.
// Undo and redo already carry their generated notes in the store's snapshots.
import type { Store } from '../core/ops.ts';
import type {
  AudioRef,
  AudioSlice,
  NoteRegion,
  Project,
  Region,
  RegionId,
} from '../core/schema.ts';
import { surroundingNotes } from '../core/surroundings.ts';
import type { BuiltSkill, HostSkills } from '../host/api.ts';
import { buildSkillInput } from './input.ts';
import type { SkillSample } from './kit.ts';
import type { SkillRuntime } from './runtime.ts';
import type { SkillDescription } from './worker.ts';

export interface SkillRegionStatus {
  note?: string;
  error?: string;
}

export interface AttachedSkills {
  ready: Promise<void>;
  catalog: ReadonlyMap<string, SkillDescription>;
  regions: ReadonlyMap<RegionId, SkillRegionStatus>;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

interface Build {
  description?: SkillDescription;
  error?: string;
}

const errorText = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

function sameInputs(previous: unknown[] | undefined, current: unknown[]): boolean {
  return previous?.length === current.length && current.every((item, i) => item === previous[i]);
}

// Material can itself be another skill's output. A circular chain has no first input.
function hasCircularMaterial(region: RegionId, byId: Map<RegionId, Region>): boolean {
  const visited = new Set<RegionId>();
  function reachesRegion(id: RegionId): boolean {
    if (id === region) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    const source = byId.get(id)?.source;
    return source?.kind === 'skill' && source.material.some(reachesRegion);
  }
  const source = byId.get(region)?.source;
  return source?.kind === 'skill' && source.material.some(reachesRegion);
}

/** The sample library, as whoever attaches the runtime connects it. */
export interface SkillSamples {
  list(): Promise<SkillSample[]>;
  /** Brings the sample into the project (once) and says how to refer to it. Null when it is gone. */
  audio(id: string): Promise<AudioRef | null>;
}

export function attachSkills(
  store: Store,
  runtime: SkillRuntime,
  skills: HostSkills,
  samples?: SkillSamples,
): AttachedSkills {
  const builds = new Map<string, Build>();
  const catalog = new Map<string, SkillDescription>();
  const regions = new Map<RegionId, SkillRegionStatus>();
  const inputs = new Map<RegionId, unknown[]>();
  const renderedInputs = new WeakMap<NoteRegion['notes'], unknown[]>();
  // A failed run writes no derived notes, so its reason lives outside the store snapshots.
  const failures = new WeakMap<
    NoteRegion['source'],
    { dependencies: unknown[]; reason: string }[]
  >();
  const listeners = new Set<() => void>();
  let disposed = false;
  let listed = false;
  // A derived commit notifies the store synchronously. Carry its path across worker runs
  // so overlapping skills can hear each other without feeding their output back forever.
  let generatingPath: ReadonlySet<RegionId> = new Set();
  let editVersion = 0;

  function notify() {
    for (const listener of listeners) listener();
  }

  async function generate(
    project: Project,
    region: NoteRegion,
    name: string,
    description: SkillDescription,
    dependencies: unknown[],
    path: ReadonlySet<RegionId>,
  ) {
    const id = region.id;
    const startedAt = editVersion;
    const saved = failures.get(region.source);
    if (saved) {
      failures.set(
        region.source,
        saved.filter((entry) => !sameInputs(entry.dependencies, dependencies)),
      );
    }
    try {
      const data = buildSkillInput(project, id, description.controls);
      if (samples) data.samples = await samples.list().catch(() => []);
      const output = await runtime.run(name, data);
      const slices: AudioSlice[] = [];
      let missing = 0;
      for (const piece of samples ? (output.audio ?? []) : []) {
        const audio = await samples!.audio(piece.sample).catch(() => null);
        if (!audio) {
          missing += 1;
          continue;
        }
        slices.push({
          audio,
          at: piece.at,
          length: piece.length,
          offsetSec: piece.offsetSec ?? 0,
          gainDb: piece.gainDb ?? 0,
        });
      }
      if (missing > 0) {
        const warning = `${missing} sample ${missing === 1 ? 'piece was' : 'pieces were'} left out: the sample is not in the library.`;
        output.note = output.note ? `${output.note} ${warning}` : warning;
      }
      if (inputs.get(id) !== dependencies) return;
      const previousPath = generatingPath;
      // A newer independent edit can revisit an ancestor while this worker is running.
      generatingPath = new Set(startedAt === editVersion ? path : []).add(id);
      try {
        const result = store.commit({
          ops: [
            {
              op: 'replaceNotes',
              region: id,
              notes: output.notes,
              controllers: output.controllers,
              ...(slices.length > 0 && { slices }),
            },
          ],
          author: { kind: 'skill', region: id },
          derived: true,
        });
        if (!result.ok) throw new Error(result.error.message);
        // History shares these immutable notes across snapshots that kept the same output.
        const written = result.project.tracks
          .find((track) => track.id === data.context.track.id)
          ?.regions.find((item) => item.id === id);
        if (written?.kind === 'notes') renderedInputs.set(written.notes, dependencies);
      } finally {
        generatingPath = previousPath;
      }
      if (inputs.get(id) !== dependencies) return;
      regions.set(id, { note: output.note });
    } catch (reason) {
      if (inputs.get(id) !== dependencies) return;
      const error = errorText(reason);
      const previous = failures.get(region.source) ?? [];
      failures.set(region.source, [...previous, { dependencies, reason: error }]);
      regions.set(id, { error });
    }
    notify();
  }

  function refresh(restoring = false) {
    if (generatingPath.size === 0) editVersion++;
    const project = store.project;
    const byId = new Map(project.tracks.flatMap((t) => t.regions.map((r) => [r.id, r] as const)));
    let changed = false;
    for (const id of inputs.keys()) {
      if (byId.get(id)?.source.kind === 'skill') continue;
      inputs.delete(id);
      regions.delete(id);
      changed = true;
    }

    for (const track of project.tracks) {
      for (const region of track.regions) {
        const { source, id } = region;
        if (region.kind !== 'notes' || source.kind !== 'skill') continue;
        const build = builds.get(source.skill);
        const circular = hasCircularMaterial(id, byId);
        // Compare immutable source and material by identity. Excluding this region's own
        // output lets its derived commit notify dependants without triggering itself.
        const dependencies: unknown[] = [
          build,
          build ? false : listed,
          source,
          region.start,
          region.length,
          project.tempoBpm,
          project.meter.numerator,
          project.meter.denominator,
          track.id,
          track.name,
          track.instrument?.plugin.name,
          circular,
          JSON.stringify(surroundingNotes(project, track.id, region)),
        ];
        for (const material of source.material) {
          const phrase = byId.get(material);
          if (phrase?.kind === 'notes') dependencies.push(phrase.notes, phrase.controllers);
        }
        if (sameInputs(inputs.get(id), dependencies)) continue;
        inputs.set(id, dependencies);
        if (generatingPath.has(id)) continue;
        changed = true;
        const restoredError = restoring
          ? failures.get(source)?.find((entry) => sameInputs(entry.dependencies, dependencies))
              ?.reason
          : undefined;
        const error = circular
          ? 'This skill has a circular material reference.'
          : (build?.error ??
            (!build && listed ? `Unknown skill: ${source.skill}.` : restoredError));
        regions.set(id, error !== undefined ? { error } : {});
        // A completed history snapshot already contains the exact generated note IDs.
        // A snapshot left before its run finished still needs that output when revisited.
        if (
          error === undefined &&
          build?.description &&
          (!restoring || !sameInputs(renderedInputs.get(region.notes), dependencies))
        ) {
          void generate(
            project,
            region,
            source.skill,
            build.description,
            dependencies,
            generatingPath,
          );
        }
      }
    }
    if (changed) notify();
  }

  async function register(built: BuiltSkill) {
    if (disposed) return;
    const { name } = built;
    const loading: Build = {};
    builds.set(name, loading);
    catalog.delete(name);
    refresh();
    notify();
    const result: Build = {};
    try {
      await runtime.setSkill(built);
      if (disposed || builds.get(name) !== loading) return;
      if (!built.load && built.code === undefined && !built.error) {
        result.error = `Unknown skill: ${name}.`;
      } else {
        result.description = await runtime.describe(name);
      }
    } catch (reason) {
      result.error = errorText(reason);
    }
    if (disposed || builds.get(name) !== loading) return;
    builds.set(name, result);
    if (result.description) catalog.set(name, result.description);
    refresh();
    notify();
  }

  const stopHost = skills.onChange((built) => void register(built));
  const stopStore = store.subscribe((change) => {
    if (change.kind === 'project') refresh(change.undone !== undefined);
  });
  const ready = skills.list().then(async (initial) => {
    if (disposed) return;
    // A rebuild notification may arrive while the initial host listing is in flight.
    await Promise.all(initial.filter(({ name }) => !builds.has(name)).map(register));
    if (disposed) return;
    listed = true;
    refresh();
  });
  refresh();

  return {
    ready,
    catalog,
    regions,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      disposed = true;
      stopStore();
      stopHost();
      inputs.clear();
      listeners.clear();
      for (const name of builds.keys()) {
        void runtime.setSkill({ name, builtAt: Date.now() }).catch(() => {});
      }
      builds.clear();
    },
  };
}
