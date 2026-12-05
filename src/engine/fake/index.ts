// Browser implementation of the engine protocol. Commands, including offline requests,
// report the same events as the native engine; the audio context owns the transport clock.
import {
  ENGINE_PROTOCOL,
  type EngineCommand,
  type EngineConnection,
  type EngineEvent,
} from '../protocol.ts';
import { AudioGraph, type Voice } from './audio.ts';
import { createMidiInput } from './midi.ts';
import { renderPlan, Samples } from './render.ts';
import { Transport } from './transport.ts';

type Query = Extract<EngineCommand, { id: number }>;
type Reply = Extract<EngineEvent, { re: number }>;

export function createFakeEngine(): EngineConnection {
  const context = new AudioContext();
  const graph = new AudioGraph(context);
  const samples = new Samples(context);
  const listeners = new Set<(event: EngineEvent) => void>();
  let announced = false;
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let slots = new Set<string>();

  function announce() {
    if (announced || !listeners.size || closed) return;
    announced = true;
    const ready: EngineEvent = {
      ev: 'ready',
      protocol: ENGINE_PROTOCOL,
      engine: 'fake',
      sampleRate: context.sampleRate,
      build: 'web-audio',
    };
    for (const listener of listeners) listener(ready);
  }
  function emit(event: EngineEvent) {
    announce();
    if (!closed) for (const listener of listeners) listener(event);
  }
  function errorEvent(error: unknown, re?: number) {
    emit({
      ev: 'error',
      ...(re === undefined ? {} : { re }),
      message: error instanceof Error ? error.message : String(error),
    });
  }

  const transport = new Transport(context, graph, samples, errorEvent);
  const position = () =>
    emit({ ev: 'position', ticks: transport.ticks, playing: transport.playing });
  const auditions = new Map<string, Voice>();
  const keyboard = new Map<string, Voice>();

  function tickTimer() {
    if (timer !== undefined) return;
    let beats = 0;
    timer = setInterval(() => {
      if (transport.playing) {
        transport.fill();
        position();
      }
      if (++beats % 2 === 0) emit({ ev: 'levels', ...graph.levels() });
      if (!transport.playing && !auditions.size && !keyboard.size) {
        clearInterval(timer);
        timer = undefined;
      }
    }, 1000 / 30);
  }
  function resume() {
    if (context.state !== 'running') {
      void context.resume().catch((error: unknown) => {
        if (closed) return;
        if (transport.playing) {
          transport.stop();
          position();
        }
        errorEvent(error);
      });
    }
  }
  function noteOff(voices: Map<string, Voice>, track: string, pitch: number) {
    const key = JSON.stringify([track, pitch]);
    voices.get(key)?.stop(context.currentTime);
    voices.delete(key);
  }
  function noteOn(voices: Map<string, Voice>, track: string, pitch: number, velocity: number) {
    noteOff(voices, track, pitch);
    if (!transport.plan.tracks.some((t) => t.id === track) || velocity <= 0) return;
    resume();
    voices.set(
      JSON.stringify([track, pitch]),
      graph.note(track, pitch, velocity, context.currentTime),
    );
    tickTimer();
  }
  const midi = createMidiInput({
    noteOn: (track, pitch, velocity) => noteOn(keyboard, track, pitch, velocity),
    noteOff: (track, pitch) => noteOff(keyboard, track, pitch),
    ticks: () => (transport.playing ? transport.ticks : null),
    emit,
  });

  async function answer(command: Query): Promise<Reply> {
    try {
      if (closed) throw new Error('The audio engine is closed.');
      let reply: Reply;
      switch (command.cmd) {
        case 'listPlugins':
          reply = { ev: 'plugins', re: command.id, plugins: [] };
          break;
        case 'getParams':
          reply = { ev: 'params', re: command.id, slot: command.slot, params: [] };
          break;
        case 'getState':
          reply = { ev: 'state', re: command.id, slot: command.slot, state: '' };
          break;
        case 'render':
          reply = await renderPlan(transport.plan, command, samples);
          break;
      }
      emit(reply);
      return reply;
    } catch (error) {
      errorEvent(error, command.id);
      throw error;
    }
  }

  function send(command: EngineCommand) {
    if ('id' in command) {
      void answer(command).catch(() => {
        /* answer emitted the protocol error. */
      });
      return;
    }
    if (closed) return;
    announce();
    try {
      switch (command.cmd) {
        case 'setPlan': {
          if (command.plan.version <= transport.plan.version) return;
          transport.setPlan(command.plan);
          const trackIds = new Set(command.plan.tracks.map((t) => t.id));
          for (const voices of [auditions, keyboard]) {
            for (const [key, voice] of voices) if (!trackIds.has(voice.trackId)) voices.delete(key);
          }
          const nextSlots = new Set(
            command.plan.tracks.flatMap((track) =>
              [...(track.instrument ? [track.instrument] : []), ...track.effects].map(
                (plugin) => plugin.slot,
              ),
            ),
          );
          for (const slot of nextSlots)
            if (!slots.has(slot)) emit({ ev: 'pluginStatus', slot, status: 'ready' });
          slots = nextSlots;
          break;
        }
        case 'play':
          resume();
          transport.play();
          position();
          tickTimer();
          break;
        case 'stop':
          transport.stop();
          position();
          break;
        case 'seek':
          transport.seek(command.ticks);
          position();
          break;
        case 'arm':
          if (command.track !== null) resume();
          midi.arm(command.track);
          break;
        case 'record':
          midi.record(command.on);
          break;
        case 'noteOn':
          noteOn(auditions, command.track, command.pitch, command.velocity);
          break;
        case 'noteOff':
          noteOff(auditions, command.track, command.pitch);
          break;
        case 'showPlugin':
          break;
        case 'quit':
          closed = true;
          clearInterval(timer);
          midi.dispose();
          transport.dispose();
          graph.dispose();
          auditions.clear();
          keyboard.clear();
          listeners.clear();
          void context.close().catch(() => {});
          break;
      }
    } catch (error) {
      errorEvent(error);
    }
  }

  return {
    kind: 'fake',
    send,
    async request<E extends EngineEvent & { re: number }>(command: Query) {
      return (await answer(command)) as E;
    },
    on(listener) {
      listeners.add(listener);
      queueMicrotask(announce);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
