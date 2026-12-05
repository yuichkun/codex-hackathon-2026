// The live transport and offline renderer share this mixer, sample player and polyphonic synth.
// A track keeps its channel when a plan changes, so active sources stay connected.
import type { PlanLine, PlanTrack } from '../protocol.ts';
import { lineValue } from './timing.ts';

export interface Voice {
  readonly trackId: string;
  readonly startTime: number;
  readonly ended: boolean;
  stop(when: number): void;
}

const gainFromDb = (db: number) => 10 ** (db / 20);

// Measure stereo peaks separately. An AnalyserNode alone downmixes its input to mono,
// which understates hard-panned signals and can even cancel out-of-phase stereo audio.
class PeakMeter {
  private readonly splitter: ChannelSplitterNode;
  private readonly analysers: AnalyserNode[];
  private readonly samples: Float32Array<ArrayBuffer>;

  constructor(context: BaseAudioContext, input: AudioNode) {
    this.splitter = context.createChannelSplitter(2);
    input.connect(this.splitter);
    this.analysers = [0, 1].map((channel) => {
      const analyser = context.createAnalyser();
      analyser.fftSize = 4096;
      this.splitter.connect(analyser, channel);
      return analyser;
    });
    this.samples = new Float32Array(4096);
  }

  read(): number {
    let peak = 0;
    for (const analyser of this.analysers) {
      analyser.getFloatTimeDomainData(this.samples);
      for (const sample of this.samples) peak = Math.max(peak, Math.abs(sample));
    }
    return Math.max(-120, 20 * Math.log10(peak));
  }

  disconnect(): void {
    this.splitter.disconnect();
    for (const analyser of this.analysers) analyser.disconnect();
  }
}

interface Channel {
  gain: GainNode;
  pan: StereoPannerNode;
  meter: PeakMeter;
  wave: PeriodicWave;
  voices: Set<Voice>;
  audible: boolean;
}

// A linear volume line is linear in dB and therefore exponential in gain.
// The shape at a point controls its outgoing segment, including across window boundaries.
function automateLine(
  param: AudioParam,
  points: PlanLine['points'],
  from: number,
  to: number,
  when: number,
  secondsPerTick: number,
  fallback: number,
  inDb: boolean,
): void {
  const convert = inDb ? gainFromDb : (value: number) => value;
  param.setValueAtTime(convert(lineValue(points, from, fallback)), when);
  if (points.length === 0 || to <= from) return;

  let previous: PlanLine['points'][number] | undefined;
  for (const point of points) {
    if (point.at > from) {
      const tick = Math.min(point.at, to);
      const time = when + (tick - from) * secondsPerTick;
      if (previous && previous.shape !== 'step' && point.at > previous.at) {
        const ratio = (tick - previous.at) / (point.at - previous.at);
        const target = convert(previous.value + (point.value - previous.value) * ratio);
        if (inDb) param.exponentialRampToValueAtTime(target, time);
        else param.linearRampToValueAtTime(target, time);
      } else if (point.at <= to) {
        param.setValueAtTime(convert(point.value), time);
      }
      if (point.at > to) break;
    }
    previous = point;
  }
}

export class AudioGraph {
  private readonly context: BaseAudioContext;
  private readonly channels = new Map<string, Channel>();
  private readonly master: GainNode;
  private readonly masterMeter: PeakMeter;

  constructor(context: BaseAudioContext) {
    this.context = context;
    this.master = context.createGain();
    this.master.connect(context.destination);
    this.masterMeter = new PeakMeter(context, this.master);
  }

  private makeChannel(id: string): Channel {
    const gain = this.context.createGain();
    const pan = this.context.createStereoPanner();
    gain.connect(pan);
    pan.connect(this.master);

    // Keep the fundamental dominant and vary the upper partials by track identity.
    let hash = 0;
    for (const char of id) hash = (31 * hash + char.charCodeAt(0)) >>> 0;
    const partials = Float32Array.of(0, 1, (hash % 7) / 16, (hash % 5) / 20);
    return {
      gain,
      pan,
      meter: new PeakMeter(this.context, pan),
      wave: this.context.createPeriodicWave(new Float32Array(partials.length), partials),
      voices: new Set(),
      audible: true,
    };
  }

  private removeChannel(channel: Channel): void {
    for (const voice of channel.voices) voice.stop(this.context.currentTime);
    channel.gain.disconnect();
    channel.pan.disconnect();
    channel.meter.disconnect();
  }

  sync(tracks: PlanTrack[], ticks: number, when: number): void {
    const ids = new Set(tracks.map((track) => track.id));
    for (const [id, channel] of this.channels) {
      if (ids.has(id)) continue;
      this.removeChannel(channel);
      this.channels.delete(id);
    }

    const hasSolo = tracks.some((track) => track.solo);
    for (const track of tracks) {
      const channel = this.channels.get(track.id) ?? this.makeChannel(track.id);
      this.channels.set(track.id, channel);
      channel.audible = !track.mute && (!hasSolo || track.solo);
      channel.gain.gain.cancelScheduledValues(when);
      channel.pan.pan.cancelScheduledValues(when);
      this.automate(track, ticks, ticks, when, 0);
    }
  }

  automate(track: PlanTrack, from: number, to: number, when: number, secondsPerTick: number): void {
    const channel = this.channels.get(track.id);
    if (!channel) return;
    if (!channel.audible) {
      channel.gain.gain.setValueAtTime(0, when);
      return;
    }
    const volume = track.lines.find((line) => line.target.kind === 'volume');
    const pan = track.lines.find((line) => line.target.kind === 'pan');
    automateLine(
      channel.gain.gain,
      volume?.points ?? [],
      from,
      to,
      when,
      secondsPerTick,
      track.volumeDb,
      true,
    );
    automateLine(
      channel.pan.pan,
      pan?.points ?? [],
      from,
      to,
      when,
      secondsPerTick,
      track.pan,
      false,
    );
  }

  private channel(trackId: string): Channel {
    const channel = this.channels.get(trackId);
    if (!channel) throw new Error(`Unknown audio track: ${trackId}`);
    return channel;
  }

  private voice(
    trackId: string,
    channel: Channel,
    source: AudioScheduledSourceNode,
    gain: GainNode,
    startTime: number,
  ): Voice {
    source.connect(gain);
    gain.connect(channel.gain);
    let ended = false;
    let stopTime = Infinity;
    const voice = {
      trackId,
      startTime,
      get ended() {
        return ended;
      },
      stop(when: number) {
        if (ended || when >= stopTime) return;
        stopTime = when;
        source.stop(when);
      },
    };
    channel.voices.add(voice);
    source.onended = () => {
      ended = true;
      source.disconnect();
      gain.disconnect();
      channel.voices.delete(voice);
    };
    return voice;
  }

  note(
    trackId: string,
    pitch: number,
    velocity: number,
    startTime: number,
    endTime?: number,
  ): Voice {
    const channel = this.channel(trackId);
    const source = this.context.createOscillator();
    source.setPeriodicWave(channel.wave);
    source.frequency.setValueAtTime(440 * 2 ** ((pitch - 69) / 12), startTime);
    const envelope = this.context.createGain();
    const level = (Math.max(0, Math.min(127, velocity)) / 127) * 0.17;
    const length = Math.max(0, (endTime ?? Infinity) - startTime);
    const attack = Math.min(0.006, length / 3);
    envelope.gain.setValueAtTime(0, startTime);
    envelope.gain.linearRampToValueAtTime(level, startTime + attack);
    if (endTime !== undefined) {
      envelope.gain.setValueAtTime(level, endTime - Math.min(0.025, length / 3));
      envelope.gain.linearRampToValueAtTime(0, endTime);
    }
    const voice = this.voice(trackId, channel, source, envelope, startTime);
    source.start(startTime);
    if (endTime !== undefined) voice.stop(endTime);
    return voice;
  }

  sample(
    trackId: string,
    buffer: AudioBuffer,
    offsetSec: number,
    gainDb: number,
    startTime: number,
    durationSec: number,
  ): Voice {
    const channel = this.channel(trackId);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    const volume = this.context.createGain();
    volume.gain.value = gainFromDb(gainDb);
    const voice = this.voice(trackId, channel, source, volume, startTime);
    source.start(startTime, offsetSec, durationSec);
    return voice;
  }

  levels(): { tracks: Record<string, number>; master: number } {
    const tracks = Object.fromEntries(
      Array.from(this.channels, ([id, channel]) => [id, channel.meter.read()]),
    );
    return { tracks, master: this.masterMeter.read() };
  }

  dispose(): void {
    for (const channel of this.channels.values()) this.removeChannel(channel);
    this.channels.clear();
    this.master.disconnect();
    this.masterMeter.disconnect();
  }
}
