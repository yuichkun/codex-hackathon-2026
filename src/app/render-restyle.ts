// The native renderer filters tracks, not regions, and reuses each track's MIDI and plugin
// state. Give the selected region a private, unarmed track for the duration of its export.
import type { Project, Region, Track } from '../core/schema.ts';
import { compilePlan } from '../engine/plan.ts';
import type {
  EngineCommand,
  EngineConnection,
  EngineEvent,
  Plan,
  PlanTrack,
} from '../engine/protocol.ts';
import type { HostGenerate } from '../host/api.ts';

// AI tools use positive IDs, and plugin controls count down from -1 on this connection.
// Start outside both ranges and separate editor sessions across page reloads.
let nextRenderRequest = -(2 ** 32) - crypto.getRandomValues(new Uint32Array(1))[0]! * 65536;

export function restyleTrackProject(project: Project, track: Track, region: Region): Project {
  const instrument = region.kind === 'audio' ? null : track.instrument;
  const effects = track.effects.filter((slot) => !slot.bypass);
  const slots = new Set([instrument?.id, ...effects.map((slot) => slot.id)]);
  return {
    ...project,
    tracks: [
      {
        ...track,
        regions: [region],
        instrument,
        effects,
        lines: track.lines.filter(
          ({ target }) => target.kind !== 'param' || slots.has(target.slot),
        ),
      },
    ],
  };
}

function privateTrack(project: Project, sourceFile?: string): PlanTrack {
  const track = compilePlan(project, { version: 0 }).tracks[0]!;
  const from = project.tracks[0]!.regions[0]!.start;
  // Native render starts looking for note-ons at the region boundary. Rearticulate any
  // early, human-timed note there for just the part of its sounding length that remains.
  track.notes = track.notes.filter((note) => note.start + note.length > from);
  for (const note of track.notes) {
    if (note.start < from) {
      note.length -= from - note.start;
      note.start = from;
    }
  }
  track.id = 'restyle-' + crypto.randomUUID();
  track.mute = false;
  const slotId = (id: string) => track.id + '-' + id;
  for (const slot of [...track.effects, ...(track.instrument ? [track.instrument] : [])]) {
    slot.slot = slotId(slot.slot);
  }
  // Point each automation line at its independent render slot.
  for (const line of track.lines) {
    if (line.target.kind === 'param')
      line.target = { ...line.target, slot: slotId(line.target.slot) };
  }
  if (sourceFile && track.audio[0]) track.audio[0].file = sourceFile;
  return track;
}

async function loadRenderPlugins(
  engine: EngineConnection,
  track: PlanTrack,
  sendTrack: (track: PlanTrack) => void,
) {
  const waiting = new Set(track.effects.map((slot) => slot.slot));
  if (track.instrument) waiting.add(track.instrument.slot);
  if (!waiting.size) return;
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('The render plugins did not become ready.')),
        15000,
      );
      unsubscribe = engine.on((event) => {
        if (event.ev !== 'pluginStatus' || !waiting.has(event.slot)) return;
        if (event.status === 'failed') reject(new Error('A render plugin could not be loaded.'));
        if (event.status === 'ready') {
          waiting.delete(event.slot);
          if (!waiting.size) resolve();
        }
      });
      // Warm up new plugin instances without scheduling MIDI, clips or automation.
      sendTrack({
        ...track,
        mute: true,
        solo: false,
        notes: [],
        audio: [],
        controllers: [],
        lines: [],
      });
    });
  } finally {
    unsubscribe?.();
    clearTimeout(timer);
  }
}

type Rendered = Extract<EngineEvent, { ev: 'rendered' }>;

class PendingNativeRender extends Error {
  readonly confirmed: Promise<boolean>;

  constructor(reason: unknown, confirmed: Promise<boolean>) {
    super(reason instanceof Error ? reason.message : 'The source render was interrupted.');
    this.confirmed = confirmed;
  }
}

// Unlike request(), this observer also distinguishes a real late completion from a lost
// reply and can detach without falsely telling the host that native writes have stopped.
function requestSourceRender(
  engine: EngineConnection,
  command: Extract<EngineCommand, { cmd: 'render' }>,
) {
  let terminal = false;
  let off: (() => void) | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  const reply = new Promise<Rendered>((resolve, reject) => {
    off = engine.on((event) => {
      if (!('re' in event) || event.re !== command.id) return;
      if (event.ev === 'rendered' && event.file !== command.file) return;
      if (event.ev === 'rendered' || event.ev === 'error') {
        terminal = true;
        if (event.ev === 'error') reject(new Error(event.message));
        else resolve(event);
      }
    });
    // The editor times out at 90 s. Keep listening for a bounded late completion, then
    // leave the pinned host watcher responsible for removing any later write.
    grace = setTimeout(() => reject(new Error('The native render reply was lost.')), 390_000);
    engine.send(command);
  }).finally(() => {
    off?.();
    clearTimeout(grace);
  });
  return { reply, completed: () => terminal };
}

export async function releaseRestyleSource(
  host: Pick<HostGenerate, 'discardSource'>,
  project: string,
  source: string,
  reason?: unknown,
): Promise<void> {
  if (!(reason instanceof PendingNativeRender)) return host.discardSource(project, source);
  // Park this exact grant before final cleanup, even if the reply arrives during IPC.
  await host.discardSource(project, source, true);
  void reason.confirmed
    .then(async (done) => {
      if (done) await host.discardSource(project, source);
    })
    .catch(() => {});
}

export async function renderRestyleTrack(options: {
  engine: EngineConnection;
  source: Project;
  sourceFile?: string;
  destination: string;
  base: Plan;
  send: (tracks: PlanTrack[]) => void;
  verify: () => void;
  restore: () => void;
  wait: <T>(work: Promise<T>) => Promise<T>;
}) {
  const { engine, base, verify, send, restore } = options;
  const track = privateTrack(options.source, options.sourceFile);
  const region = options.source.tracks[0]!.regions[0]!;
  track.solo = base.tracks.some((item) => item.solo);
  function append(item: PlanTrack) {
    verify();
    send([...base.tracks, item]);
  }
  let operation: ReturnType<typeof requestSourceRender> | undefined;
  try {
    try {
      await options.wait(loadRenderPlugins(engine, track, append));
      append(track);
      // These commands are enqueued in order in the same turn. The native engine finishes
      // the offline render before processing the restored arrangement.
      operation = requestSourceRender(engine, {
        cmd: 'render',
        id: nextRenderRequest--,
        start: region.start,
        length: region.length,
        tracks: [track.id],
        file: options.destination,
      });
    } finally {
      restore();
    }
    const reply = await options.wait(operation.reply);
    if (reply.file !== options.destination || !(reply.seconds > 0)) {
      throw new Error('The engine could not write the selected region.');
    }
    if (reply.peakDb <= -120) throw new Error('The rendered region is silent.');
  } catch (reason) {
    if (operation && !operation.completed()) {
      const confirmed = operation.reply.then(operation.completed, operation.completed);
      throw new PendingNativeRender(reason, confirmed);
    }
    throw reason;
  }
}
