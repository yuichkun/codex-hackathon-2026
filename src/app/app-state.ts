// Connects the immutable project and editor session to the host and playback engine.
// Only project changes compile a new plan. Transport feedback never triggers a recompile.
import { computed, ref, shallowRef } from 'vue';
import { demoProject } from '../core/fixtures.ts';
import type { Transaction } from '../core/ops.ts';
import { emptySession } from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { createFakeEngine } from '../engine/fake/index.ts';
import { compilePlan } from '../engine/plan.ts';
import type { EngineCommand, EngineConnection, EngineEvent } from '../engine/protocol.ts';
import type { HostApi } from '../host/api.ts';

export function createAppState(host: HostApi, makeFakeEngine = createFakeEngine) {
  const store = createStore(demoProject);
  const project = shallowRef(store.project);
  const session = shallowRef(store.session);
  const history = shallowRef(store.history);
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
  const scoreParts = computed(() =>
    project.value.tracks.flatMap((track) =>
      track.regions
        .filter((region) => region.kind === 'notes')
        .map((region) => ({ track, region })),
    ),
  );
  const selectedRegions = computed(() => session.value.selection.regions);
  const scoreRegions = computed(() => {
    const ids = selectedRegions.value;
    if (ids.length <= 1 && focusedRegion.value) return [focusedRegion.value];
    return scoreParts.value
      .filter(({ region }) => ids.includes(region.id))
      .map(({ region }) => region);
  });

  function toggleScorePart(id: string) {
    const ids = new Set(scoreRegions.value.map((region) => region.id));
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    const parts = scoreParts.value.filter(({ region }) => ids.has(region.id));
    const focus = store.session.focusedRegion;
    store.setSession({
      focusedRegion: focus && ids.has(focus) ? focus : (parts[0]?.region.id ?? null),
      selection: {
        ...store.session.selection,
        regions: parts.map(({ region }) => region.id),
        tracks: [...new Set(parts.map(({ track }) => track.id))],
        notes: [],
      },
    });
  }

  let engine = host.engine ?? makeFakeEngine();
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
    project.value = change.project;
    const previous = history.value;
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
    clearTimeout(startupTimer);
    clearTimeout(errorTimer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    unsubscribeEngine?.();
    unsubscribeStore();
    if (engine.kind === 'fake') engine.send({ cmd: 'quit' });
    else {
      for (const [pitch, track] of auditionTracks) engine.send({ cmd: 'noteOff', track, pitch });
      engine.send({ cmd: 'stop' });
    }
  }

  return {
    store,
    project,
    session,
    history,
    focusedRegion,
    scoreParts,
    scoreRegions,
    toggleScorePart,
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
