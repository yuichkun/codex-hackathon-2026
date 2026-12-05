// Connects the immutable project and editor session to the host and playback engine.
// Only project changes compile a new plan. Transport feedback never triggers a recompile.
import { computed, ref, shallowRef, triggerRef } from 'vue';
import { createAiSession } from '../ai/session.ts';
import { demoProject } from '../core/fixtures.ts';
import type { Transaction } from '../core/ops.ts';
import { emptySession, type ControlValue, type CurvePoint } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { createFakeEngine } from '../engine/fake/index.ts';
import { compilePlan } from '../engine/plan.ts';
import type { EngineCommand, EngineConnection, EngineEvent } from '../engine/protocol.ts';
import type { HostApi } from '../host/api.ts';
import { attachSkills } from '../skills/attach.ts';
import { createSkillRuntime } from '../skills/runtime.ts';

export function createAppState(host: HostApi, makeFakeEngine = createFakeEngine) {
  const store = createStore(demoProject);
  const project = shallowRef(store.project);
  const session = shallowRef(store.session);
  const history = shallowRef(store.history);
  const aiChangedRegions = shallowRef<string[]>([]);
  const canUndo = computed(() => history.value.length > 0);
  const redoCount = ref(0);
  const canRedo = computed(() => redoCount.value > 0);
  const engineKind = ref<EngineConnection['kind'] | null>(null);
  const error = ref<string | null>(null);
  const focusedTrack = computed(() =>
    project.value.tracks.find((track) =>
      track.regions.some((region) => region.id === session.value.focusedRegion),
    ),
  );
  const focusedRegion = computed(() => {
    const region = focusedTrack.value?.regions.find(
      (item) => item.id === session.value.focusedRegion,
    );
    return region?.kind === 'notes' ? region : undefined;
  });

  const attachment = shallowRef<ReturnType<typeof attachSkills>>();
  const skills = computed(() =>
    Array.from(attachment.value?.catalog ?? [], ([name, description]) => ({
      name,
      ...description,
    })),
  );
  const focusedSkill = computed(() => {
    const source = focusedRegion.value?.source;
    return source?.kind === 'skill' ? attachment.value?.catalog.get(source.skill) : undefined;
  });
  const skillRegionId = computed(() => {
    const region = focusedRegion.value;
    return region?.source.kind === 'skill' ? region.id : undefined;
  });
  const focusedSkillStatus = computed(() => {
    const region = skillRegionId.value;
    return region ? attachment.value?.regions.get(region) : undefined;
  });

  let engine = host.engine ?? makeFakeEngine();
  // T-29 supplies the authoring guide and runs skill previews against the library.
  const skillAuthoringUnavailable = () =>
    Promise.reject(new Error('Skill authoring is unavailable.'));
  const ai = createAiSession(host.ai, {
    store,
    engine: () => engine,
    skills: {
      list: async () =>
        (await host.skills.list()).map((skill) => skill.name).join('\n') || 'No skills.',
      guide: skillAuthoringUnavailable,
      trySkill: skillAuthoringUnavailable,
    },
  });
  let unsubscribeEngine: (() => void) | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  let version = 0;
  let planSent = false;
  let disposed = false;
  let projectFolder: string | undefined;
  const pending: EngineCommand[] = [];
  const auditionTracks = new Map<number, string>();

  function showError(reason: unknown) {
    if (disposed) return;
    error.value = reason instanceof Error ? reason.message : String(reason);
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
      error.value = null;
    }, 4500);
  }

  // A saved song can reference relative audio files. Only send their resolved paths,
  // and drop an obsolete snapshot if an edit overtakes an asynchronous host lookup.
  async function sendPlan() {
    const target = engine;
    const snapshot = store.project;
    const plan = compilePlan(snapshot, { version: ++version });
    try {
      const audio = plan.tracks.flatMap((track) => track.audio);
      if (audio.length) {
        const folder = projectFolder ?? snapshot.name;
        await Promise.all(
          audio.map(async (clip) => {
            clip.file = await host.storage.pathOf(folder, clip.file);
          }),
        );
      }
      if (disposed || target !== engine || plan.version !== version || snapshot !== store.project)
        return;
      target.send({ cmd: 'setPlan', plan });
      planSent = true;
      for (const command of pending.splice(0)) target.send(command);
    } catch (reason) {
      showError(reason);
    }
  }

  function schedulePlan() {
    if (engineKind.value === null || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      void sendPlan();
    });
  }

  function send(command: EngineCommand) {
    if (planSent) engine.send(command);
    else pending.push(command);
  }

  function useFallback() {
    clearTimeout(startupTimer);
    unsubscribeEngine?.();
    engine = makeFakeEngine();
    subscribeEngine();
  }

  function subscribeEngine() {
    const target = engine;
    function onEvent(event: EngineEvent) {
      if (disposed || engine !== target) return;
      if (event.ev === 'ready') {
        clearTimeout(startupTimer);
        if (engineKind.value === null) {
          engineKind.value = event.engine;
          void sendPlan();
        }
      } else if (event.ev === 'error') {
        if (target.kind === 'native' && engineKind.value === null) useFallback();
        else showError(event.message);
      } else if (event.ev === 'position') {
        store.setSession({ playhead: event.ticks, playing: event.playing });
      }
    }
    if (target.kind === 'native') startupTimer = setTimeout(useFallback, 3000);
    const off = target.on(onEvent);
    if (engine !== target) {
      off();
      return;
    }
    unsubscribeEngine = off;
    // The stand-in is immediately usable, including during the gesture that unlocks audio.
    if (target.kind === 'fake' && engineKind.value === null) {
      engineKind.value = 'fake';
      void sendPlan();
    }
  }

  const unsubscribeStore = store.subscribe((change) => {
    if (change.kind === 'session') {
      if (session.value.armedTrack !== change.session.armedTrack)
        send({ cmd: 'arm', track: change.session.armedTrack });
      session.value = change.session;
      return;
    }
    const beforeProject = project.value;
    project.value = change.project;
    const previous = history.value;
    if (
      change.undone === undefined &&
      change.step?.author.kind === 'ai' &&
      change.step.id !== previous.at(-1)?.id
    ) {
      // Unedited regions are shared between snapshots, even on an edited track.
      const before = new Set(beforeProject.tracks.flatMap((track) => track.regions));
      aiChangedRegions.value = change.project.tracks.flatMap((track) =>
        track.regions.filter((region) => !before.has(region)).map((region) => region.id),
      );
    }
    history.value = store.history;
    if (change.undone === true) redoCount.value++;
    else if (change.undone === false) redoCount.value = Math.max(0, redoCount.value - 1);
    else if (!change.step || history.value.at(-1)?.id !== previous.at(-1)?.id) redoCount.value = 0;
    schedulePlan();
  });

  function focusFirstRegion() {
    const track = store.project.tracks.find((track) =>
      track.regions.some((r) => r.kind === 'notes'),
    );
    const region = track?.regions.find((r) => r.kind === 'notes');
    store.setSession({
      focusedRegion: region?.id ?? null,
      selection: {
        ...emptySession().selection,
        tracks: track ? [track.id] : [],
        regions: region ? [region.id] : [],
      },
    });
  }

  async function openLastProject() {
    const initial = store.project;
    try {
      const projects = await host.storage.listProjects();
      const latest = projects.sort((a, b) => b.modifiedAt - a.modifiedAt)[0];
      if (!latest || disposed) return;
      const saved = await host.storage.loadProject(latest.name);
      // Don't overwrite a change made while the host was still reading.
      if (!saved || disposed || store.project !== initial) return;
      projectFolder = latest.name;
      store.load(saved);
      focusFirstRegion();
    } catch (reason) {
      showError(reason);
    }
  }

  function commit(tx: Transaction) {
    const result = store.commit(tx);
    if (!result.ok) showError(result.error.message);
    return result;
  }

  function placeSkill(name: string) {
    const track = store.session.selection.tracks[0];
    const skill = attachment.value?.catalog.get(name);
    if (!track || !skill) return;
    const { start, length } = store.project.loop;
    const result = commit({
      author: { kind: 'human' },
      label: `Place ${skill.title}`,
      ops: [{ op: 'placeSkill', track, start, length, skill: name, name: skill.title }],
    });
    const region = result.ok && result.created[0];
    if (region)
      store.setSession({
        focusedRegion: region,
        selection: { ...store.session.selection, tracks: [track], regions: [region], notes: [] },
      });
  }

  // Bind a panel's callbacks to its region. Finishing an old panel's gesture during
  // unmount must never send its last value to the region that just gained focus.
  const skillPanelEvents = computed(() => {
    const region = skillRegionId.value;
    if (!region) return {};
    let gesture: string | undefined;
    let lastPreview: string | undefined;
    return {
      values(values: Record<string, ControlValue>, { live }: { live: boolean }) {
        const encoded = JSON.stringify(values);
        if (live) gesture ??= crypto.randomUUID();
        if (live || encoded !== lastPreview)
          commit({
            author: { kind: 'human' },
            label: 'Set skill values',
            gesture,
            ops: [{ op: 'setSkill', region, values }],
          });
        if (!live) gesture = undefined;
        lastPreview = live ? encoded : undefined;
      },
      curve(name: string, points: CurvePoint[] | null) {
        commit({
          author: { kind: 'human' },
          label: 'Set skill curve',
          ops: [{ op: 'setSkill', region, curves: { [name]: points } }],
        });
      },
      detach() {
        commit({
          author: { kind: 'human' },
          label: 'Detach skill',
          ops: [{ op: 'detachSkill', region }],
        });
      },
    };
  });

  function audition({ pitch, velocity, on }: { pitch: number; velocity: number; on: boolean }) {
    if (on) {
      const track = focusedTrack.value?.id;
      if (!track) return;
      auditionTracks.set(pitch, track);
      send({ cmd: 'noteOn', track, pitch, velocity });
    } else {
      const track = auditionTracks.get(pitch);
      if (!track) return;
      auditionTracks.delete(pitch);
      send({ cmd: 'noteOff', track, pitch });
    }
  }

  focusFirstRegion();
  subscribeEngine();
  const loaded = openLastProject();
  // Opening a saved project wins over generating the initial fixture's skill regions.
  void loaded.then(() => {
    if (disposed) return;
    const attached = attachSkills(store, createSkillRuntime(), host.skills);
    attachment.value = attached;
    attached.subscribe(() => triggerRef(attachment));
    void attached.ready.catch(showError);
  });
  let saving = Promise.resolve();
  function save() {
    // Preserve shortcut order even when two writes overlap on disk.
    const snapshot = store.project;
    const folder = projectFolder ?? snapshot.name;
    saving = saving.then(() => host.storage.saveProject(folder, snapshot)).catch(showError);
    return saving;
  }

  function dispose() {
    disposed = true;
    ai.dispose();
    clearTimeout(startupTimer);
    clearTimeout(errorTimer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    unsubscribeEngine?.();
    unsubscribeStore();
    attachment.value?.dispose();
    if (engine.kind === 'fake') engine.send({ cmd: 'quit' });
    else {
      for (const [pitch, track] of auditionTracks) engine.send({ cmd: 'noteOff', track, pitch });
      engine.send({ cmd: 'stop' });
    }
  }

  return {
    ai,
    aiChangedRegions,
    store,
    project,
    session,
    history,
    focusedRegion,
    skills,
    focusedSkill,
    focusedSkillStatus,
    skillPanelEvents,
    placeSkill,
    engineKind,
    error,
    canUndo,
    canRedo,
    loaded,
    commit,
    setSession: store.setSession,
    undo: store.undo,
    redo: store.redo,
    save,
    audition,
    dispose,
    play: () => send({ cmd: 'play' }),
    stop: () => send({ cmd: 'stop' }),
    seek: (ticks: number) => send({ cmd: 'seek', ticks }),
    record(on: boolean) {
      send({ cmd: 'record', on });
      store.setSession({ recording: on });
    },
  };
}
