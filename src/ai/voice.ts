// Opens a microphone and a transcription-only WebRTC session on the user's request.
// Only completed utterances leave this module. Stopping invalidates pending work immediately.
import type { AiEvent, HostAi, HostVoice } from '../host/api.ts';

// Voice-only capability of the Electron client. Other hosts can still implement HostAi as-is.
export type VoiceReceipt = 'accepted' | 'not-sent' | 'unknown';
export interface VoiceTransport {
  sendVoice(request: Parameters<HostAi['send']>[0]): Promise<VoiceReceipt>;
  steerVoice(id: string, text: string): Promise<VoiceReceipt>;
}

export function tryVoiceStart(
  ai: HostAi,
  request: Parameters<HostAi['send']>[0],
): Promise<VoiceReceipt> {
  const client: HostAi & Partial<VoiceTransport> = ai;
  return client.sendVoice?.(request) ?? Promise.resolve('not-sent');
}

export function tryVoiceSteer(ai: HostAi, id: string, text: string): Promise<VoiceReceipt> {
  const client: HostAi & Partial<VoiceTransport> = ai;
  return client.steerVoice?.(id, text) ?? Promise.resolve('not-sent');
}

export type VoiceDelivery = { status: 'accepted'; id: string } | { status: 'not-sent' | 'unknown' };

export function createVoiceDeliveryQueue(callbacks: {
  deliver(text: string): Promise<VoiceDelivery>;
  pending(): void;
  accepted(id: string, text: string): void;
  failed(text: string, uncertain: boolean): void;
}) {
  const waiting: string[] = [];
  let state: 'idle' | 'sending' | 'failed' = 'idle';
  let disposed = false;

  async function deliverNext() {
    const text = waiting[0];
    if (state !== 'idle' || text === undefined) return;
    state = 'sending';
    callbacks.pending();
    if (disposed) return;
    let result: VoiceDelivery;
    try {
      result = await callbacks.deliver(text);
    } catch {
      // An IPC failure may occur after the host received the command.
      result = { status: 'unknown' };
    }
    if (disposed) return;
    if (result.status !== 'accepted') {
      state = 'failed';
      callbacks.failed(text, result.status === 'unknown');
      return;
    }
    waiting.shift();
    state = 'idle';
    callbacks.accepted(result.id, text);
    void deliverNext();
  }

  return {
    enqueue(text: string) {
      if (disposed || !text.trim()) return;
      waiting.push(text);
      void deliverNext();
    },
    retry() {
      if (state !== 'failed') return;
      state = 'idle';
      void deliverNext();
    },
    dispose() {
      disposed = true;
      waiting.length = 0;
    },
  };
}

// The corner notification follows the latest spoken request without taking keyboard focus.
export function createVoiceFeedback(show: (message: string) => void) {
  let request: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  function flash(message: string) {
    clearTimeout(timer);
    const line = message.replace(/\s+/g, ' ').trim();
    show(line.length > 120 ? line.slice(0, 119) + '…' : line);
    timer = setTimeout(() => show(''), 4_000);
  }

  function clear() {
    request = null;
    clearTimeout(timer);
    show('');
  }

  return {
    pending() {
      if (!disposed) clear();
    },
    failed(uncertain: boolean) {
      if (disposed) return;
      flash(
        uncertain
          ? 'Voice delivery unconfirmed. Check the assistant.'
          : 'Voice command not sent. Retry in the assistant.',
      );
    },
    heard(requestId: string, text: string) {
      if (disposed) return;
      request = requestId;
      flash(`Heard: “${text}”`);
    },
    receive(event: AiEvent) {
      if (event.id !== request) return;
      if (event.kind === 'activity') flash(event.text);
      if (event.kind === 'tool') {
        const result = event.summary || event.name;
        flash(event.ok ? result : `Tool failed: ${result}`);
      }
      if (event.kind === 'done') {
        request = null;
        const messages = {
          completed: 'Request complete.',
          failed: 'Request failed.',
          interrupted: 'Request stopped.',
        };
        flash(messages[event.status]);
      }
    },
    dispose() {
      disposed = true;
      clear();
    },
  };
}

export type VoiceState = 'idle' | 'connecting' | 'listening';

interface VoiceCallbacks {
  onState(state: VoiceState): void;
  onPartial(text: string): void;
  onFinal(text: string): void;
  onLevel(level: number): void;
  onError(message: string): void;
}

interface VoiceDevices {
  microphone(): Promise<MediaStream>;
  peer(): RTCPeerConnection;
  fetch: typeof fetch;
}

const browserDevices: VoiceDevices = {
  microphone: () => navigator.mediaDevices.getUserMedia({ audio: true, video: false }),
  peer: () => new RTCPeerConnection(),
  fetch: (...args) => fetch(...args),
};

const connectionError = 'Voice input could not connect. You can still type your request.';

function receiveTranscripts(callbacks: VoiceCallbacks, fail: () => void) {
  const partials = new Map<string, string>();
  const predecessors = new Map<string, string | null>();
  const transcripts = new Map<string, string>();
  const delivered = new Set<string>();
  let latestCommit: string | null = null;

  // Commit events establish speech order. A transcript can finish before a previous turn,
  // or even before its own commit arrives. Release only turns with a delivered predecessor.
  function flush() {
    for (;;) {
      const next = [...predecessors].find(([, prev]) => prev === null || delivered.has(prev));
      if (!next) return;
      const [id] = next;
      const text = transcripts.get(id);
      if (text === undefined) return;
      predecessors.delete(id);
      transcripts.delete(id);
      delivered.add(id);
      if (text) callbacks.onFinal(text);
    }
  }

  return (data: unknown) => {
    if (typeof data !== 'string') return;
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (!event || typeof event !== 'object' || !('type' in event)) return;
    if (
      event.type === 'error' ||
      event.type === 'conversation.item.input_audio_transcription.failed'
    ) {
      fail();
      return;
    }
    if (!('item_id' in event) || typeof event.item_id !== 'string' || delivered.has(event.item_id))
      return;
    const id = event.item_id;
    if (event.type === 'input_audio_buffer.committed') {
      if (predecessors.has(id)) return;
      // previous_item_id is optional. Without it, use the ordered channel's commit sequence.
      const previous = 'previous_item_id' in event ? event.previous_item_id : latestCommit;
      if (previous !== null && typeof previous !== 'string') return;
      predecessors.set(id, previous);
      latestCommit = id;
      flush();
      return;
    }
    if (transcripts.has(id)) return;
    if (
      event.type === 'conversation.item.input_audio_transcription.delta' &&
      'delta' in event &&
      typeof event.delta === 'string'
    ) {
      partials.set(id, (partials.get(id) ?? '') + event.delta);
      callbacks.onPartial([...partials.values()].join(' '));
    }
    if (
      event.type === 'conversation.item.input_audio_transcription.completed' &&
      'transcript' in event &&
      typeof event.transcript === 'string'
    ) {
      transcripts.set(id, event.transcript.trim());
      partials.delete(id);
      callbacks.onPartial([...partials.values()].join(' '));
      flush();
    }
  };
}

// Read the local microphone level from the WebRTC sender without opening a second audio input.
async function readLevel(sender: RTCRtpSender, report: (level: number) => void) {
  try {
    const stats = await sender.getStats();
    stats.forEach((entry) => {
      if (entry.type === 'media-source' && typeof entry.audioLevel === 'number') {
        report(entry.audioLevel);
      }
    });
  } catch {
    // Some browsers do not expose local audio statistics.
  }
}

export function createVoiceInput(
  host: HostVoice,
  callbacks: VoiceCallbacks,
  devices: VoiceDevices = browserDevices,
) {
  let cleanup: (() => void) | undefined;

  function stop() {
    cleanup?.();
  }

  async function start() {
    if (cleanup) return;
    const controller = new AbortController();
    const { signal } = controller;
    let mic: MediaStream | undefined;
    let peer: RTCPeerConnection | undefined;
    let channel: RTCDataChannel | undefined;
    let meter: ReturnType<typeof setInterval> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    cleanup = () => {
      cleanup = undefined;
      controller.abort();
      clearInterval(meter);
      clearTimeout(timeout);
      mic?.getTracks().forEach((track) => track.stop());
      channel?.close();
      peer?.close();
      callbacks.onPartial('');
      callbacks.onLevel(0);
      callbacks.onState('idle');
    };
    const fail = (message: string) => {
      if (signal.aborted) return;
      stop();
      callbacks.onError(message);
    };
    callbacks.onState('connecting');
    let error = 'Microphone unavailable. Check its permission or type your request.';
    try {
      const stream = await devices.microphone();
      if (signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mic = stream;
      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error();
      // Start transmitting only once the session can receive and display transcription events.
      track.enabled = false;
      track.onended = () => fail('The microphone disconnected. You can still type your request.');
      error = connectionError;
      timeout = setTimeout(() => fail(connectionError), 30_000);
      peer = devices.peer();
      const sender = peer.addTrack(track, stream);
      channel = peer.createDataChannel('oai-events');
      const receive = receiveTranscripts(callbacks, () => fail(connectionError));
      channel.onmessage = (event) => {
        if (!signal.aborted) receive(event.data);
      };
      channel.onopen = () => {
        if (signal.aborted) return;
        clearTimeout(timeout);
        track.enabled = true;
        callbacks.onState('listening');
        meter = setInterval(() => {
          void readLevel(sender, (level) => {
            if (!signal.aborted) callbacks.onLevel(level);
          });
        }, 125);
      };
      channel.onclose = channel.onerror = () => fail(connectionError);
      peer.onconnectionstatechange = () => {
        if (peer?.connectionState === 'failed' || peer?.connectionState === 'disconnected') {
          fail(connectionError);
        }
      };

      const offer = await peer.createOffer();
      if (signal.aborted) return;
      if (!offer.sdp) throw new Error();
      await peer.setLocalDescription(offer);
      if (signal.aborted) return;
      const token = await host.token();
      if (signal.aborted) return;
      const response = await devices.fetch('https://api.openai.com/v1/realtime/calls', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/sdp' },
        body: offer.sdp,
        redirect: 'error',
        signal,
      });
      if (!response.ok) throw new Error();
      const sdp = await response.text();
      if (!signal.aborted) await peer.setRemoteDescription({ type: 'answer', sdp });
    } catch {
      fail(error);
    }
  }

  return { start, stop };
}
