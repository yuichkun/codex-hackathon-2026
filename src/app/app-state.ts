// Connects the immutable project and editor session to the host and playback engine.
// Only project changes compile a new plan. Transport feedback never triggers a recompile.
import { computed, ref, shallowRef, triggerRef } from 'vue';
import { createAiSession } from '../ai/session.ts';
import { createToolSkills } from '../ai/skills-deps.ts';
import { demoProject } from '../core/fixtures.ts';
import type { HistoryStep, Transaction } from '../core/ops.ts';
import {
  emptySession,
  PPQ,
  type ControlValue,
  type CurvePoint,
  type Project,
  type Session,
} from '../core/schema.ts';
import { createStore } from '../core/store.ts';
import { createFakeEngine } from '../engine/fake/index.ts';
import { compilePlan } from '../engine/plan.ts';
import type { EngineCommand, EngineConnection, EngineEvent, Plan } from '../engine/protocol.ts';
import type { HostApi } from '../host/api.ts';
import { attachSkills } from '../skills/attach.ts';
import { createSkillRuntime } from '../skills/runtime.ts';
import { createPluginControls } from './plugins.ts';
import { createRecording } from './record.ts';
import { renderRestyleTrack, restyleTrackProject } from './render-restyle.ts';
import { createSampleActions } from './views/samples/place.ts';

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
  const recordGrid = ref(PPQ / 4);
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
    selectScoreParts(scoreParts.value.filter(({ region }) => ids.has(region.id)));
  }

  function selectScoreParts(parts: typeof scoreParts.value) {
    const focus = parts.find(({ region }) => region.id === store.session.focusedRegion) ?? parts[0];
    store.setSession({
      focusedRegion: focus?.region.id ?? null,
      selection: {
        ...store.session.selection,
        regions: parts.map(({ region }) => region.id),
        tracks: [...new Set(parts.map(({ track }) => track.id))],
        notes: [],
      },
    });
  }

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
  const sampleActions = createSampleActions(host, store, () => projectFolder ?? store.project.name);
  const ai = createAiSession(host.ai, {
    store,
    engine: () => engine,
    prepareToListen,
    samples: sampleActions,
    skills: createToolSkills(host.skills, store),
  });
  const plugins = createPluginControls(store, () => engine, showError);
  let unsubscribeEngine: (() => void) | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  let sendingPlan: Promise<void> | undefined;
  let version = 0;
  let planSequence = 0;
  let sentPlan: Plan | undefined;
  let renderingSource = false;
  let sentProject: Project | null = null;
  let disposed = false;
  let projectFolder: string | undefined;
  const pending: EngineCommand[] = [];
  const auditionTracks = new Map<number, string>();
  let take: ReturnType<typeof createRecording> | undefined;
  let stoppingTake = false;
  const recordingFocus = new WeakMap<
    HistoryStep,
    { created: string; previous: Pick<Session, 'focusedRegion' | 'selection'> }
  >();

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
    plugins.restoreParamDefaults(plan);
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
    plan.version = ++planSequence;
    target.send({ cmd: 'setPlan', plan });
    sentPlan = plan;
    sentProject = snapshot;
    for (const command of pending.splice(0)) target.send(command);
  }

  // A queued edit supersedes the in-flight plan even before the next frame sends its replacement.
  function isCurrentPlan(plan: Promise<void> | undefined) {
    return !disposed && plan === sendingPlan && frame === undefined;
  }

  function updatePlan() {
    const current = sendPlan();
    sendingPlan = current;
    void current.catch((reason: unknown) => {
      if (isCurrentPlan(current)) showError(reason);
    });
  }

  // Rendering reads the engine's last plan. Flush edits queued for the next frame
  // and wait for any audio path lookups before measuring the project.
  async function prepareToListen() {
    if (engineKind.value === null) throw new Error('The playback engine is not ready.');
    while (!disposed) {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
        frame = undefined;
        updatePlan();
      }
      const current = sendingPlan;
      try {
        await current;
      } catch (reason) {
        if (isCurrentPlan(current)) throw reason;
        continue;
      }
      if (isCurrentPlan(current)) return;
    }
    throw new Error('The project editor is closed.');
  }

  function schedulePlan() {
    if (engineKind.value === null || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      updatePlan();
    });
  }

  async function renderRestyleSource(snapshot: Project, regionId: string, file: string) {
    if (renderingSource) throw new Error('A region is already being rendered.');
    const native = engine;
    if (native.kind !== 'native' || engineKind.value !== 'native')
      throw new Error('Restyling needs the native Mac audio engine.');
    const track = snapshot.tracks.find((item) => item.regions.some((r) => r.id === regionId));
    const region = track?.regions.find((r) => r.id === regionId);
    if (!track || !region || region.mute) throw new Error('Select an unmuted region to restyle.');
    function verify() {
      if (
        disposed ||
        engine !== native ||
        store.project !== snapshot ||
        store.session.selection.regions[0] !== regionId
      ) {
        throw new Error('The selected region changed. Try again.');
      }
      if (take || store.session.playing || store.session.recording) {
        throw new Error('Stop playback and recording before restyling.');
      }
    }
    renderingSource = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error('Rendering the selected region timed out.')),
        90_000,
      );
    });
    // Race each step, so a late reply can never resume the export or send its audio.
    const wait = <T>(work: Promise<T>) => Promise.race([work, expired]);
    try {
      verify();
      await wait(prepareToListen());
      verify();
      // Capture only this track's plugin settings into an independent snapshot. Save can
      // update the live document; this fresh single-region project never enters the store.
      const subset = restyleTrackProject(snapshot, track, region);
      const source = await wait(plugins.capture(subset, snapshot));
      const sourceFile =
        region.kind === 'audio'
          ? await wait(host.storage.pathOf(projectFolder ?? snapshot.name, region.audio.file))
          : undefined;
      verify();
      const base = sentPlan;
      if (!base || sentProject !== snapshot) throw new Error('The engine is not ready to render.');
      let appended = false;
      await renderRestyleTrack({
        engine: native,
        source,
        sourceFile,
        destination: file,
        base,
        verify,
        wait,
        send(tracks) {
          native.send({ cmd: 'setPlan', plan: { ...base, tracks, version: ++planSequence } });
          appended = true;
        },
        restore() {
          // A more recent edit may have replaced the temporary plan while plugins loaded.
          if (appended && !disposed && engine === native && sentPlan === base) {
            native.send({ cmd: 'setPlan', plan: { ...base, version: ++planSequence } });
          }
        },
      });
      verify();
    } finally {
      clearTimeout(timeout);
      renderingSource = false;
    }
  }

  function send(command: EngineCommand) {
    if (sentProject) engine.send(command);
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
      plugins.onEvent(event);
      if (event.ev === 'ready') {
        clearTimeout(startupTimer);
        if (engineKind.value === null) {
          engineKind.value = event.engine;
          updatePlan();
        }
      } else if (event.ev === 'error') {
        if (target.kind === 'native' && engineKind.value === null) useFallback();
        else showError(event.message);
      } else if (event.ev === 'midiIn') {
        take?.midi(event);
      } else if (event.ev === 'position') {
        if (event.playing) take?.position(event.ticks);
        else if (take && (stoppingTake || store.session.playing)) finishRecording(event.ticks);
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
      updatePlan();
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
    if (change.undone && change.step) {
      const focus = recordingFocus.get(change.step);
      const { focusedRegion, selection } = store.session;
      if (focus && (focusedRegion === focus.created || selection.regions.includes(focus.created))) {
        const remaining = scoreParts.value.filter(({ region }) =>
          selection.regions.includes(region.id),
        );
        if (remaining.length) selectScoreParts(remaining);
        else if (focusedRegion === focus.created) store.setSession(focus.previous);
      }
    }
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
      if (!saved || disposed || take || store.project !== initial) return;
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

  function finishRecording(ticks: number) {
    if (!take) return;
    const tx = take.finish(store.project, ticks);
    if (!stoppingTake) send({ cmd: 'record', on: false });
    take = undefined;
    stoppingTake = false;
    store.setSession({ recording: false });
    if (!tx) return;
    const result = commit(tx);
    if (!result.ok) return;
    const index = tx.ops.findIndex((op) => op.op === 'addNoteRegion');
    const created = result.created[index];
    const op = tx.ops[index];
    if (created && op?.op === 'addNoteRegion' && op.track === store.session.armedTrack) {
      // Undo needs a valid editing target only if this take still has focus.
      const step = store.history.at(-1);
      const { focusedRegion, selection } = store.session;
      if (step) recordingFocus.set(step, { created, previous: { focusedRegion, selection } });
      store.setSession({
        focusedRegion: created,
        selection: { ...emptySession().selection, tracks: [op.track], regions: [created] },
      });
    }
  }

  function stop() {
    if (take && !stoppingTake) {
      stoppingTake = true;
      send({ cmd: 'record', on: false });
    }
    // The stopped position acknowledges the exact end of any held notes.
    send({ cmd: 'stop' });
  }

  function record(on: boolean) {
    if (!on) {
      if (take) stop();
      return;
    }
    if (take) return;
    const { armedTrack, selection, playhead } = store.session;
    const track = armedTrack ?? selection.tracks[0];
    if (!track || !store.project.tracks.some((item) => item.id === track)) {
      showError('Select a MIDI recording track first.');
      return;
    }
    take = createRecording(
      track,
      playhead,
      () => sentProject?.loop ?? store.project.loop,
      recordGrid.value,
    );
    store.setSession({ recording: true, armedTrack: track });
    send({ cmd: 'record', on: true });
    send({ cmd: 'play' });
  }

  function setSession(patch: Partial<Session>) {
    const track = patch.armedTrack !== undefined ? patch.armedTrack : patch.selection?.tracks[0];
    if (track !== undefined && track !== store.session.armedTrack) {
      if (take) stop();
      store.setSession({ ...patch, armedTrack: track });
    } else {
      store.setSession(patch);
    }
  }

  function selectRecordTrack(id: string) {
    const track = store.project.tracks.find((item) => item.id === id);
    if (!track) return;
    const region = track.regions.find((item) => item.kind === 'notes');
    setSession({
      armedTrack: id,
      focusedRegion: region?.id ?? null,
      selection: { ...emptySession().selection, tracks: [id], regions: region ? [region.id] : [] },
    });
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
    saving = saving
      .then(async () =>
        host.storage.saveProject(folder, await plugins.capture(snapshot, sentProject)),
      )
      .catch(showError);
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
      if (take) engine.send({ cmd: 'record', on: false });
      for (const [pitch, track] of auditionTracks) engine.send({ cmd: 'noteOff', track, pitch });
      engine.send({ cmd: 'stop' });
    }
  }

  return {
    ai,
    aiChangedRegions,
    get projectFolder() {
      return projectFolder ?? store.project.name;
    },
    sampleActions,
    renderRestyleSource,
    store,
    plugins,
    project,
    session,
    history,
    focusedRegion,
    skills,
    focusedSkill,
    focusedSkillStatus,
    skillPanelEvents,
    placeSkill,
    scoreParts,
    scoreRegions,
    toggleScorePart,
    engineKind,
    error,
    canUndo,
    canRedo,
    recordGrid,
    loaded,
    commit,
    setSession,
    selectRecordTrack,
    undo: store.undo,
    redo: store.redo,
    save,
    audition,
    dispose,
    play: () => send({ cmd: 'play' }),
    stop,
    record,
    seek(ticks: number) {
      if (take) stop();
      send({ cmd: 'seek', ticks });
    },
  };
}
