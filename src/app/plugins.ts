// Coordinates the track's plugin slots with the engine that hosts their editors.
// Project edits, including a parameter moved in the native window, go through the store.
import { shallowRef } from 'vue';
import { apply } from '../core/apply.ts';
import type { Op, Store, Transaction } from '../core/ops.ts';
import type { PluginSlot, Project, Track } from '../core/schema.ts';
import type {
  EngineConnection,
  EngineEvent,
  ParamInfo,
  Plan,
  PluginInfo,
} from '../engine/protocol.ts';

type Reply<E extends EngineEvent['ev']> = Extract<EngineEvent, { ev: E }>;
export type SlotStatus = Pick<Reply<'pluginStatus'>, 'status' | 'message'>;

// AI tool handlers use positive request IDs on the same connection.
let nextRequest = -1;

function slots(track: Track) {
  return track.instrument ? [track.instrument, ...track.effects] : track.effects;
}

export function createPluginControls(
  store: Store,
  engine: () => EngineConnection,
  onError: (reason: unknown) => void,
) {
  const catalog = shallowRef<PluginInfo[] | null>(null);
  const statuses = shallowRef<Record<string, SlotStatus>>({});
  const params = shallowRef<Record<string, ParamInfo[]>>({});
  const editedParams = new Map<string, Set<string>>();
  let listRequest = 0;

  function trackOf(slot: string) {
    return store.project.tracks.find((track) => slots(track).some((item) => item.id === slot));
  }

  async function list(rescan = false) {
    const target = engine();
    const id = (listRequest = nextRequest--);
    try {
      const result = await target.request<Reply<'plugins'>>({ cmd: 'listPlugins', id, rescan });
      if (engine() === target && listRequest === id) catalog.value = result.plugins;
    } catch (reason) {
      if (engine() === target && listRequest === id) onError(reason);
    }
  }

  async function loadParams(slot: string) {
    const target = engine();
    const status = statuses.value[slot];
    try {
      const result = await target.request<Reply<'params'>>({
        cmd: 'getParams',
        slot,
        id: nextRequest--,
      });
      if (target === engine() && statuses.value[slot] === status && trackOf(slot))
        params.value = { ...params.value, [slot]: result.params };
    } catch (reason) {
      if (target === engine() && statuses.value[slot] === status && trackOf(slot)) onError(reason);
    }
  }

  function edit(op: Op, label: string, gesture?: string) {
    const result = store.commit({ author: { kind: 'human' }, ops: [op], label, gesture });
    if (!result.ok) onError(result.error.message);
    return result;
  }

  function insert(track: string, plugin: PluginInfo) {
    const op = plugin.instrument ? 'setInstrument' : 'addEffect';
    const result = edit({ op, track, plugin }, `Insert ${plugin.name}`);
    return result.ok ? (result.created[0] ?? undefined) : undefined;
  }

  function remove(track: string, slot: string) {
    const instrument = store.project.tracks.find((item) => item.id === track)?.instrument;
    edit(
      instrument?.id === slot
        ? { op: 'setInstrument', track, plugin: null }
        : { op: 'removeEffect', track, slot },
      'Remove plugin',
    );
  }

  function setParam(track: string, slot: string, param: string, value: number, gesture?: string) {
    edit(
      { op: 'setPlugin', track, slot, params: { [param]: value } },
      'Change plugin parameter',
      gesture,
    );
  }

  function makeLine(track: string, slot: string, param: string, value: number) {
    const { start, length } = store.project.loop;
    edit(
      {
        op: 'setLine',
        track,
        target: { kind: 'param', slot, param },
        points: [
          { at: start, value },
          { at: start + length, value },
        ],
      },
      'Automate plugin parameter',
    );
  }

  function onEvent(event: EngineEvent) {
    if (event.ev !== 'pluginStatus' && event.ev !== 'paramChanged') return;
    const track = trackOf(event.slot);
    if (!track) return;
    if (event.ev === 'pluginStatus') {
      const { slot, status, message } = event;
      statuses.value = { ...statuses.value, [slot]: { status, message } };
      if (status === 'ready') void loadParams(slot);
      else {
        params.value = { ...params.value, [slot]: [] };
        editedParams.delete(slot);
      }
      return;
    }
    const { slot, param, value } = event;
    const current = slots(track).find((item) => item.id === slot)?.params[param];
    if (current === undefined || Math.fround(current) !== Math.fround(value))
      setParam(track.id, slot, param, value);
  }

  // A native slot keeps its current sound across plans. Undoing the first change to
  // a parameter removes its override, so explicitly send its pre-edit value once more.
  function restoreParamDefaults(plan: Plan) {
    for (const track of plan.tracks) {
      const plugins = track.instrument ? [track.instrument, ...track.effects] : track.effects;
      for (const plugin of plugins) {
        const changed = editedParams.get(plugin.slot) ?? new Set<string>();
        for (const key of Object.keys(plugin.params)) changed.add(key);
        if (!changed.size) continue;
        editedParams.set(plugin.slot, changed);
        for (const info of params.value[plugin.slot] ?? []) {
          if (changed.has(info.id) && !Object.hasOwn(plugin.params, info.id))
            plugin.params[info.id] = info.value;
        }
      }
    }
  }

  async function captureSlot(
    target: EngineConnection,
    track: string,
    slot: PluginSlot,
    sentTrack: Track | undefined,
  ): Promise<Op | undefined> {
    // Only refresh overrides already sent to this plugin. An app edit can still
    // be waiting for the next plan when Save is pressed.
    const sent = sentTrack && slots(sentTrack).find((item) => item.id === slot.id);
    const overrides = new Set(
      Object.keys(slot.params).filter((id) => sent?.params[id] === slot.params[id]),
    );
    // The native value of an automated parameter reflects the line at the
    // playhead. Keep its fixed value for when the line is removed.
    for (const { target, points } of sentTrack?.lines ?? []) {
      if (points.length && target.kind === 'param' && target.slot === slot.id)
        overrides.delete(target.param);
    }
    const [{ state }, live] = await Promise.all([
      target.request<Reply<'state'>>({ cmd: 'getState', slot: slot.id, id: nextRequest-- }),
      overrides.size
        ? target.request<Reply<'params'>>({ cmd: 'getParams', slot: slot.id, id: nextRequest-- })
        : undefined,
    ]);
    const params = Object.fromEntries(
      (live?.params ?? [])
        .filter(
          ({ id, value }) =>
            overrides.has(id) && Math.fround(value) !== Math.fround(slot.params[id]!),
        )
        .map(({ id, value }) => [id, value]),
    );
    if (state !== slot.state || Object.keys(params).length)
      return { op: 'setPlugin', track, slot: slot.id, state, params };
  }

  async function capture(
    snapshot: Project,
    sentProject: Project | null = snapshot,
  ): Promise<Project> {
    const target = engine();
    // A stand-in cannot serialize the native plugin. Keep its last saved state.
    if (target.kind === 'fake') return snapshot;
    const sentTracks = new Map(sentProject?.tracks.map((track) => [track.id, track]));
    const changes = await Promise.all(
      snapshot.tracks.flatMap((track) =>
        slots(track).map((slot) => captureSlot(target, track.id, slot, sentTracks.get(track.id))),
      ),
    );
    if (engine() !== target)
      throw new Error('The engine changed while capturing plugin states. Save again.');
    const ops = changes.filter((op) => op !== undefined);
    if (!ops.length) return snapshot;
    const tx: Transaction = { author: { kind: 'engine' }, label: 'Capture plugin states', ops };
    // A later edit may have removed a slot or opened another project while saving.
    // In that case serialize the snapshot requested by Save and leave the live song alone.
    const result = store.project === snapshot ? store.commit(tx) : apply(snapshot, tx);
    if (!result.ok) throw new Error(result.error.message);
    return result.project;
  }

  return {
    catalog,
    statuses,
    params,
    list,
    loadParams,
    onEvent,
    insert,
    remove,
    setParam,
    makeLine,
    capture,
    restoreParamDefaults,
    open: (slot: string) => engine().send({ cmd: 'showPlugin', slot, show: true }),
  };
}
