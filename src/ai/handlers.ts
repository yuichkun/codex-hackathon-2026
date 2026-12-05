// Runs the AI's tools against the same project, session and engine as the musician.
// The skill library supplies descriptions and previews; handlers never run skill code.
import type { SampleActions } from '../app/views/samples/place.ts';
import { searchSamples } from '../app/views/samples/search.ts';
import type { Op, Store } from '../core/ops.ts';
import type { ControlValue, Session } from '../core/schema.ts';
import { quartersToTicks } from '../core/time.ts';
import type { EngineConnection, EngineEvent } from '../engine/protocol.ts';
import { convertOp, readControlValues } from './convert.ts';
import { audioQuarters, describeProject, describeRegion } from './describe.ts';
import { TOOLS, type RunTool, type ToolResult } from './tools.ts';

export interface ToolSkills {
  list(): Promise<string>;
  guide(): Promise<string>;
  trySkill(input: {
    skill: string;
    values: Record<string, ControlValue>;
    lengthTicks: number;
    seed?: number;
  }): Promise<ToolResult>;
}

export interface ToolDependencies {
  store: Store;
  engine: () => EngineConnection;
  prepareToListen?: () => Promise<void>;
  skills: ToolSkills;
  samples?: SampleActions;
}

type Input = Record<string, unknown>;
type Reply<K extends EngineEvent['ev']> = Extract<EngineEvent, { ev: K }>;
const success = (text: string): ToolResult => ({ ok: true, text });
const failure = (text: string): ToolResult => ({ ok: false, text });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function isObject(value: unknown): value is Input {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkedInput(name: string, input: unknown): Input {
  const spec = TOOLS.find((tool) => tool.name === name);
  if (!spec) throw new Error(`Unknown tool "${name}".`);
  if (!isObject(input)) throw new Error(`${name} needs an input object.`);
  const fields = spec.input.properties;
  for (const key of Object.keys(input)) {
    if (!isObject(fields) || !Object.hasOwn(fields, key)) {
      throw new Error(`${name} does not accept the field "${key}".`);
    }
  }
  return input;
}

function stringField(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`${name} must be a string.`);
  return value;
}

function ids(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || !value.every((id): id is string => typeof id === 'string')) {
    throw new Error(`${name} must be an array of IDs.`);
  }
  return value;
}

function numberField(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${name} must be a finite number.`);
  }
  return value;
}

function time(value: unknown, name: string, duration = false): number {
  const quarters = numberField(value, name);
  const ticks = quartersToTicks(quarters);
  if (!Number.isSafeInteger(ticks) || quarters < 0 || (duration && ticks < 1)) {
    throw new Error(
      `${name} must be a representable ${duration ? 'positive length' : 'nonnegative position'} in quarter notes.`,
    );
  }
  return ticks;
}

function applyOps(store: Store, input: Input, agent: string): ToolResult {
  const label = stringField(input.label, 'label');
  if (!Array.isArray(input.ops) || !input.ops.length) return failure('Provide at least one op.');
  const ops: Op[] = [];
  let tempoBpm = store.project.tempoBpm;
  for (const [index, raw] of input.ops.entries()) {
    try {
      const op = convertOp(raw, tempoBpm);
      ops.push(op);
      if (op.op === 'setProject' && op.tempoBpm !== undefined) tempoBpm = op.tempoBpm;
    } catch (error) {
      return failure(`Op ${index + 1}: ${message(error)}`);
    }
  }
  const result = store.commit({ author: { kind: 'ai', agent }, label, ops });
  if (!result.ok) {
    return failure(`Op ${result.error.index + 1} (${result.error.code}): ${result.error.message}`);
  }
  const created = result.created.flatMap((id, index) =>
    id === null ? [] : [`op ${index + 1}: ${id}`],
  );
  return success(
    `Applied ${ops.length} op(s).${created.length ? ` Created ${created.join(', ')}.` : ''}`,
  );
}

function setFocus({ store, engine }: ToolDependencies, input: Input): ToolResult {
  const tracks = new Set(store.project.tracks.map((track) => track.id));
  const regions = new Set(
    store.project.tracks.flatMap((track) => track.regions.map((region) => region.id)),
  );
  function known(id: string, allowed: Set<string>, kind: string): string {
    if (!allowed.has(id))
      throw new Error(`Unknown ${kind} "${id}". Call get_project for current IDs.`);
    return id;
  }
  const patch: Partial<Session> = {};
  if ('region' in input) {
    patch.focusedRegion =
      input.region === null ? null : known(stringField(input.region, 'region'), regions, 'region');
  }
  if ('selectTracks' in input || 'selectRegions' in input) {
    const selection = { ...store.session.selection };
    if ('selectTracks' in input)
      selection.tracks = ids(input.selectTracks, 'selectTracks').map((id) =>
        known(id, tracks, 'track'),
      );
    if ('selectRegions' in input)
      selection.regions = ids(input.selectRegions, 'selectRegions').map((id) =>
        known(id, regions, 'region'),
      );
    patch.selection = selection;
  }
  if ('armTrack' in input) {
    patch.armedTrack =
      input.armTrack === null
        ? null
        : known(stringField(input.armTrack, 'armTrack'), tracks, 'track');
    engine().send({ cmd: 'arm', track: patch.armedTrack });
  }
  if (Object.keys(patch).length) store.setSession(patch);
  return success('Focus updated.');
}

// Engine connections correlate simultaneous requests by numeric ID, including calls from other panels.
let nextRequestId = crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1 || 1;

export function createToolHandlers(deps: ToolDependencies): RunTool {
  const { store, engine, skills } = deps;
  return async ({ name, input: raw, agent }) => {
    try {
      const input = checkedInput(name, raw);
      switch (name) {
        case 'get_project':
          return success(describeProject(store.project, store.session));
        case 'get_region':
          return success(describeRegion(store.project, stringField(input.region, 'region')));
        case 'apply_ops':
          return applyOps(store, input, agent);
        case 'transport': {
          const action = input.action;
          if (action === 'seek') {
            engine().send({ cmd: 'seek', ticks: time(input.at, 'at') });
          } else if (action === 'play' || action === 'stop') {
            if ('at' in input) time(input.at, 'at');
            engine().send({ cmd: action });
          } else {
            return failure('action must be play, stop or seek.');
          }
          return success(`Sent ${action} to the engine.`);
        }
        case 'set_focus':
          return setFocus(deps, input);
        case 'list_plugins': {
          const search = 'search' in input ? stringField(input.search, 'search').toLowerCase() : '';
          const { plugins } = await engine().request<Reply<'plugins'>>({
            cmd: 'listPlugins',
            id: nextRequestId++,
          });
          const matches = plugins.filter(
            ({ name, vendor }) =>
              name.toLowerCase().includes(search) || vendor.toLowerCase().includes(search),
          );
          return success(
            matches
              .map(
                ({ instrument, ...plugin }) =>
                  `${instrument ? 'Instrument' : 'Effect'}: ${JSON.stringify(plugin)}`,
              )
              .join('\n') || 'No matching plugins.',
          );
        }
        case 'get_plugin_params': {
          const slot = stringField(input.slot, 'slot');
          const { params } = await engine().request<Reply<'params'>>({
            cmd: 'getParams',
            id: nextRequestId++,
            slot,
          });
          return success(
            params
              .map(
                (param) =>
                  `${param.id} ${param.name}: ${param.value} (${param.text}), default ${param.default}`,
              )
              .join('\n') || `No parameters for ${slot}.`,
          );
        }
        case 'listen': {
          const start = time(input.start, 'start');
          const length = time(input.length, 'length', true);
          const tracks = 'tracks' in input ? ids(input.tracks, 'tracks') : undefined;
          if (deps.prepareToListen) await deps.prepareToListen();
          const tempoBpm = store.project.tempoBpm;
          const result = await engine().request<Reply<'rendered'>>({
            cmd: 'render',
            id: nextRequestId++,
            start,
            length,
            ...(tracks && { tracks }),
            // An empty destination measures the range without exporting audio.
            file: '',
          });
          return success(
            `peak ${result.peakDb.toFixed(1)} dB, ${result.peakDb >= 0 ? 'clipping' : 'no clipping'}, average ${result.rmsDb.toFixed(1)} dB, measured length ${audioQuarters(result.seconds, tempoBpm)} quarter notes.`,
          );
        }
        case 'search_samples': {
          if (!deps.samples) return failure('The sample library is unavailable.');
          const bpm = 'bpm' in input ? numberField(input.bpm, 'bpm') : undefined;
          if (bpm !== undefined && bpm <= 0) return failure('bpm must be positive.');
          const matches = searchSamples(await deps.samples.list(), {
            bpm,
            ...('query' in input && { query: stringField(input.query, 'query') }),
            ...('key' in input && { key: stringField(input.key, 'key') }),
            ...('kind' in input && { kind: stringField(input.kind, 'kind') }),
          });
          return success(
            JSON.stringify(
              matches.map(({ id, name, seconds, bpm, key, kind, tags }) => ({
                id,
                name,
                length: audioQuarters(seconds, store.project.tempoBpm),
                bpm,
                key,
                kind,
                tags,
              })),
            ),
          );
        }
        case 'place_sample': {
          if (!deps.samples) return failure('The sample library is unavailable.');
          const region = await deps.samples.place(
            stringField(input.id, 'id'),
            stringField(input.track, 'track'),
            time(input.start, 'start'),
            { kind: 'ai', agent },
          );
          return success(`Placed sample in region ${region}.`);
        }
        case 'list_skills':
          return success(await skills.list());
        case 'skill_guide':
          return success(await skills.guide());
        case 'try_skill':
          return await skills.trySkill({
            skill: stringField(input.skill, 'skill'),
            values: 'values' in input ? readControlValues(input.values) : {},
            lengthTicks: time('length' in input ? input.length : 16, 'length', true),
            ...('seed' in input && { seed: numberField(input.seed, 'seed') }),
          });
        default:
          return failure(`Unknown tool "${name}".`);
      }
    } catch (error) {
      return failure(message(error));
    }
  };
}
