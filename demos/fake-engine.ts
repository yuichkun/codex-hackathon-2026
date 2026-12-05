// This hand-written two-bar plan exercises loop playback and live plan replacement.
// The chord is shared by both versions, so a dropped voice is easy to hear.
import { PPQ } from '../src/core/schema.ts';
import { barTicks, formatPosition, parsePitch, quartersToTicks } from '../src/core/time.ts';
import { createFakeEngine } from '../src/engine/fake/index.ts';
import type { EngineEvent, Plan, PlanNote, PlanTrack } from '../src/engine/protocol.ts';

const meter = { numerator: 4, denominator: 4 } as const;
const length = barTicks(meter) * 2;

function note(at: number, duration: number, name: string, velocity: number): PlanNote {
  return {
    start: quartersToTicks(at),
    length: quartersToTicks(duration),
    pitch: parsePitch(name),
    velocity,
  };
}

const chord = ['C3', 'G3', 'B3', 'E4'].map((name) => note(0, 8, name, 58));
const melodies = {
  rise: [
    note(0, 0.75, 'G4', 92),
    note(1, 0.4, 'B4', 78),
    note(1.5, 0.4, 'D5', 84),
    note(2, 1.5, 'E5', 90),
    note(4, 0.75, 'B4', 84),
    note(5, 0.75, 'D5', 78),
    note(6, 1.5, 'G5', 91),
  ],
  fall: [
    note(0, 1.4, 'G5', 91),
    note(1.5, 0.4, 'E5', 80),
    note(2, 0.75, 'D5', 85),
    note(3, 0.75, 'B4', 78),
    note(4, 1.4, 'D5', 88),
    note(5.5, 0.4, 'B4', 80),
    note(6, 1.5, 'G4', 90),
  ],
};
type Variation = keyof typeof melodies;

function track(id: string, notes: PlanNote[], pan: number): PlanTrack {
  return {
    id,
    notes,
    instrument: null,
    effects: [],
    controllers: [],
    lines: [],
    audio: [],
    volumeDb: -6,
    pan,
    mute: false,
    solo: false,
  };
}

function element(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing demo element: ${id}`);
  return node;
}

const engine = createFakeEngine();
const chordTrack = track('chord', chord, -0.15);
let version = 0;
let requestId = 0;
const play = document.querySelector<HTMLButtonElement>('#play')!;
const stop = document.querySelector<HTMLButtonElement>('#stop')!;
const render = document.querySelector<HTMLButtonElement>('#render')!;
const state = element('state');
const position = element('position');
const cursor = element('cursor');
const studio = element('studio');
const result = element('result');

function drawNotes(lane: string, notes: PlanNote[], lowPitch: number, highPitch: number) {
  const blocks = notes.map((item) => {
    const block = document.createElement('span');
    block.className = 'note';
    block.style.left = `${(100 * item.start) / length}%`;
    block.style.width = `calc(${(100 * item.length) / length}% - 2px)`;
    block.style.top = `${10 + (72 * (highPitch - item.pitch)) / (highPitch - lowPitch)}%`;
    return block;
  });
  element(lane).replaceChildren(...blocks);
}

function setVariation(variation: Variation) {
  const melody = melodies[variation];
  const plan: Plan = {
    version: ++version,
    ppq: PPQ,
    tempoBpm: 96,
    meter,
    loop: { start: 0, length, enabled: true },
    tracks: [chordTrack, track('melody', melody, 0.2)],
  };
  engine.send({ cmd: 'setPlan', plan });
  drawNotes('melody', melody, 67, 79);
  for (const id of ['rise', 'fall'])
    element(id).setAttribute('aria-pressed', String(id === variation));
  element('score').setAttribute(
    'aria-label',
    `Two-bar score: ${variation === 'rise' ? 'rising' : 'falling'} melody above a sustained C major seventh chord`,
  );
  result.textContent = '';
}

engine.on((event) => {
  if (event.ev === 'position') {
    const label = event.playing ? 'Playing' : 'Stopped';
    if (state.textContent !== label) state.textContent = label;
    studio.dataset.playing = String(event.playing);
    play.disabled = event.playing;
    stop.disabled = !event.playing;
    position.textContent = formatPosition(Math.round(event.ticks), meter);
    cursor.style.left = `clamp(0px, ${(100 * event.ticks) / length}%, calc(100% - 2px))`;
  } else if (event.ev === 'error') {
    element('error').textContent = event.message;
  }
});

drawNotes('chord', chord, 48, 64);
setVariation('rise');
play.onclick = () => engine.send({ cmd: 'play' });
stop.onclick = () => engine.send({ cmd: 'stop' });
element('seek').onclick = () => engine.send({ cmd: 'seek', ticks: barTicks(meter) });
element('rise').onclick = () => setVariation('rise');
element('fall').onclick = () => setVariation('fall');
render.onclick = async () => {
  element('error').textContent = '';
  render.disabled = true;
  const measuredVersion = version;
  result.textContent = 'Measuring…';
  try {
    const measured = await engine.request<Extract<EngineEvent, { ev: 'rendered' }>>({
      cmd: 'render',
      id: ++requestId,
      start: 0,
      length,
      file: 'loop.wav',
    });
    if (measuredVersion === version) {
      result.textContent = `${measured.seconds.toFixed(2)} s · Peak ${measured.peakDb.toFixed(1)} dB · RMS ${measured.rmsDb.toFixed(1)} dB`;
    }
  } catch (error) {
    result.textContent = '';
    element('error').textContent = error instanceof Error ? error.message : String(error);
  } finally {
    render.disabled = false;
  }
};
window.addEventListener('pagehide', (event) => {
  engine.send({ cmd: event.persisted ? 'stop' : 'quit' });
});
