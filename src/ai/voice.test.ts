// Exercise one voice session with a fake microphone, peer and signaling transport.
// No audio devices, network requests or API credentials are needed.
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import {
  createVoiceDeliveryQueue,
  createVoiceFeedback,
  createVoiceInput,
  type VoiceDelivery,
} from './voice.ts';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup() {
  const track = { kind: 'audio', enabled: true, stop: vi.fn(), onended: null };
  const stream = {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
  const microphone = vi.fn(async () => stream);
  const getStats = vi.fn(
    async () => new Map([['mic', { type: 'media-source', kind: 'audio', audioLevel: 0.4 }]]),
  );
  const channel = {
    onopen: null as (() => void) | null,
    onmessage: null as ((event: { data: string }) => void) | null,
    onclose: null as (() => void) | null,
    close: vi.fn(),
  };
  const pc = {
    addTrack: vi.fn(() => ({ getStats })),
    createDataChannel: vi.fn(() => channel),
    createOffer: vi.fn(async () => ({ type: 'offer', sdp: 'mock-offer' })),
    setLocalDescription: vi.fn(async () => {}),
    setRemoteDescription: vi.fn(async () => {}),
    close: vi.fn(),
  };
  const peer = vi.fn(() => pc as unknown as RTCPeerConnection);
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => new Response('mock-answer'));
  const host = {
    status: async () => ({ state: 'ready' as const }),
    token: vi.fn(async () => 'mock-client-secret'),
  };
  const events = {
    onState: vi.fn(),
    onPartial: vi.fn(),
    onFinal: vi.fn(),
    onError: vi.fn(),
    onLevel: vi.fn(),
  };
  const input = createVoiceInput(host, events, { microphone, peer, fetch });
  return { input, events, host, microphone, peer, fetch, stream, track, pc, channel };
}

const prefix = 'conversation.item.input_audio_transcription.';
function committed(itemId: string, previousItemId?: string | null) {
  return {
    data: JSON.stringify({
      type: 'input_audio_buffer.committed',
      item_id: itemId,
      previous_item_id: previousItemId,
    }),
  };
}

function frame(type: string, properties: Record<string, string>) {
  return {
    data: JSON.stringify({
      type: prefix + type,
      item_id: 'item-1',
      content_index: 0,
      ...properties,
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected network access');
    }),
  );
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('acquires nothing before start and signals with only the short-lived token', async () => {
  const { input, host, microphone, peer, fetch, pc, events, channel, track } = setup();
  expect(microphone).not.toHaveBeenCalled();
  expect(host.token).not.toHaveBeenCalled();
  expect(peer).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();

  const started = input.start();
  await input.start();
  await started;
  expect(host.token).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
  const [url, request] = fetch.mock.calls[0]!;
  expect(url).toBe('https://api.openai.com/v1/realtime/calls');
  expect(request).toMatchObject({ method: 'POST', body: 'mock-offer' });
  const headers = new Headers(request?.headers);
  expect(headers.get('Authorization')).toBe('Bearer mock-client-secret');
  expect(headers.get('Content-Type')).toBe('application/sdp');
  expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'mock-answer' });
  expect(track.enabled).toBe(false);
  channel.onopen!();
  expect(track.enabled).toBe(true);
  expect(events.onState).toHaveBeenLastCalledWith('listening');
  await vi.advanceTimersByTimeAsync(500);
  expect(events.onLevel).toHaveBeenCalledWith(0.4);
  input.stop();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(pc.close).toHaveBeenCalledOnce();
  expect(channel.close).toHaveBeenCalledOnce();
  expect(events.onState).toHaveBeenLastCalledWith('idle');
});

it('shows partial words, delivers each final once and ignores late events after stop', async () => {
  const { input, channel, events } = setup();
  await input.start();
  channel.onopen!();
  const receive = channel.onmessage!;
  receive(committed('item-1'));
  receive(frame('delta', { delta: 'Add' }));
  receive(frame('delta', { delta: ' bass' }));
  expect(events.onPartial).toHaveBeenLastCalledWith('Add bass');
  expect(events.onFinal).not.toHaveBeenCalled();
  receive(frame('delta', { delta: 'Keep the drums.', item_id: 'item-2' }));
  const final = frame('completed', { transcript: 'Add bass.' });
  receive(final);
  receive(final);
  receive(committed('empty', 'item-1'));
  receive(frame('completed', { transcript: ' ', item_id: 'empty' }));
  expect(events.onFinal).toHaveBeenCalledExactlyOnceWith('Add bass.');
  expect(events.onPartial).toHaveBeenLastCalledWith('Keep the drums.');
  input.stop();
  receive(committed('late', 'empty'));
  receive(frame('completed', { transcript: 'Ignored.', item_id: 'late' }));
  expect(events.onFinal).toHaveBeenCalledOnce();
});

it('releases a microphone permission that arrives after stop without opening a connection', async () => {
  const { input, microphone, stream, track, fetch, host, events } = setup();
  const permission = deferred<MediaStream>();
  microphone.mockReturnValueOnce(permission.promise);
  const pending = input.start();
  input.stop();
  permission.resolve(stream);
  await pending;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(host.token).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(events.onError).not.toHaveBeenCalled();
});

it('discards a token that arrives after the musician stops', async () => {
  const { input, host, track, fetch, events } = setup();
  const token = deferred<string>();
  const requested = deferred<void>();
  host.token.mockImplementationOnce(() => {
    requested.resolve();
    return token.promise;
  });
  const pending = input.start();
  await requested.promise;
  input.stop();
  token.resolve('mock-expired-session');
  await pending;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  expect(events.onFinal).not.toHaveBeenCalled();
});

it.each(['microphone', 'token', 'signaling'] as const)(
  'returns to idle after %s fails and keeps diagnostics private',
  async (stage) => {
    const { input, microphone, host, track, fetch, events } = setup();
    const failure = new Error('mock-sensitive-detail');
    if (stage === 'microphone') microphone.mockRejectedValueOnce(failure);
    if (stage === 'token') host.token.mockRejectedValueOnce(failure);
    if (stage === 'signaling')
      fetch.mockResolvedValueOnce(new Response(failure.message, { status: 403 }));
    await input.start();
    expect(events.onState).toHaveBeenLastCalledWith('idle');
    expect(events.onError).toHaveBeenCalledOnce();
    expect(events.onError.mock.calls[0]![0]).not.toContain(failure.message);
    expect(events.onFinal).not.toHaveBeenCalled();
    if (stage !== 'microphone') expect(track.stop).toHaveBeenCalledOnce();
    if (stage !== 'signaling') expect(fetch).not.toHaveBeenCalled();
  },
);

it('closes the microphone and offers another attempt after the data channel disconnects', async () => {
  const { input, channel, events, track, host } = setup();
  await input.start();
  channel.onopen!();
  channel.onclose!();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(events.onState).toHaveBeenLastCalledWith('idle');
  expect(events.onError).toHaveBeenCalledOnce();
  expect(events.onFinal).not.toHaveBeenCalled();
  await input.start();
  expect(host.token).toHaveBeenCalledTimes(2);
  input.stop();
});

it('delivers committed utterances once in speech order when their finals arrive in reverse', async () => {
  const { input, channel, events } = setup();
  await input.start();
  channel.onopen!();
  const receive = channel.onmessage!;
  receive(committed('item-1', null));
  receive(committed('item-2', 'item-1'));
  receive(frame('delta', { delta: 'Add bass' }));
  expect(events.onFinal).not.toHaveBeenCalled();
  const first = frame('completed', { transcript: 'Add bass.' });
  const next = frame('completed', { item_id: 'item-2', transcript: 'Keep it low.' });
  receive(next);
  expect(events.onFinal).not.toHaveBeenCalled();
  receive(first);
  receive(committed('item-1', null));
  receive(first);
  receive(next);
  expect(events.onFinal.mock.calls).toEqual([['Add bass.'], ['Keep it low.']]);
  input.stop();
});

it('holds early finals until their commits link to the first utterance', async () => {
  const { input, channel, events } = setup();
  await input.start();
  channel.onopen!();
  const receive = channel.onmessage!;
  receive(frame('completed', { item_id: 'b', transcript: 'Then drums.' }));
  receive(committed('b', 'a'));
  receive(frame('completed', { item_id: 'a', transcript: 'First bass.' }));
  expect(events.onFinal).not.toHaveBeenCalled();
  receive(committed('a', null));
  expect(events.onFinal.mock.calls).toEqual([['First bass.'], ['Then drums.']]);
  input.stop();
});

it('skips an empty predecessor and releases the next committed turn', async () => {
  const { input, channel, events } = setup();
  await input.start();
  channel.onopen!();
  const receive = channel.onmessage!;
  receive(committed('silent', null));
  receive(committed('next', 'silent'));
  receive(frame('completed', { item_id: 'next', transcript: 'Add piano.' }));
  expect(events.onFinal).not.toHaveBeenCalled();
  receive(frame('completed', { item_id: 'silent', transcript: '  ' }));
  expect(events.onFinal).toHaveBeenCalledExactlyOnceWith('Add piano.');
  input.stop();
});

it('discards pending finals when stopped even if a missing predecessor arrives later', async () => {
  const { input, channel, events } = setup();
  await input.start();
  channel.onopen!();
  const receive = channel.onmessage!;
  receive(committed('first', null));
  receive(committed('later', 'first'));
  receive(frame('completed', { item_id: 'later', transcript: 'Lower it.' }));
  input.stop();
  await input.start();
  channel.onopen!();
  receive(frame('completed', { item_id: 'first', transcript: 'Add bass.' }));
  expect(events.onFinal).not.toHaveBeenCalled();
  input.stop();
});

it('shows the heard phrase and progress for its request and refreshes the four-second timeout', () => {
  const show = vi.fn();
  const feedback = createVoiceFeedback(show);
  const id = 'voice-request';
  feedback.heard(id, 'Add a bass line.');
  expect(show).toHaveBeenCalledExactlyOnceWith('Heard: “Add a bass line.”');
  feedback.receive({ id: 'typed-request', kind: 'activity', text: 'Unrelated work' });
  feedback.receive({ id, kind: 'delta', text: 'Chat text' });
  feedback.receive({ id, kind: 'message', text: 'Chat message' });
  expect(show).toHaveBeenCalledOnce();

  vi.advanceTimersByTime(3500);
  feedback.receive({ id, kind: 'activity', text: 'Writing bass' });
  expect(show).toHaveBeenLastCalledWith('Writing bass');
  vi.advanceTimersByTime(600);
  expect(show).toHaveBeenCalledTimes(2);
  feedback.receive({ id, kind: 'tool', name: 'apply_ops', ok: true, summary: 'Added bass notes' });
  expect(show).toHaveBeenLastCalledWith('Added bass notes');
  feedback.receive({ id, kind: 'tool', name: 'read_project', ok: true, summary: '' });
  expect(show).toHaveBeenLastCalledWith('read_project');
  vi.advanceTimersByTime(3999);
  expect(show).toHaveBeenCalledTimes(4);
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenLastCalledWith('');
  feedback.dispose();
});

it.each([
  ['completed', 'Request complete.'],
  ['failed', 'Request failed.'],
  ['interrupted', 'Request stopped.'],
] as const)(
  'shows the %s outcome for the matching voice request and hides it on time',
  (status, message) => {
    const show = vi.fn();
    const feedback = createVoiceFeedback(show);
    feedback.heard('current', 'Tighten the rhythm.');
    feedback.receive({ id: 'earlier', kind: 'done', status: 'completed' });
    expect(show).toHaveBeenCalledOnce();
    feedback.receive({ id: 'current', kind: 'done', status });
    expect(show).toHaveBeenLastCalledWith(message);
    vi.advanceTimersByTime(4000);
    expect(show).toHaveBeenLastCalledWith('');
    feedback.dispose();
  },
);

it('cancels the pending dismissal when voice feedback is disposed', () => {
  const show = vi.fn();
  const feedback = createVoiceFeedback(show);
  feedback.heard('first', 'Add bass.');
  feedback.heard('second', 'Add drums.');
  feedback.receive({ id: 'first', kind: 'done', status: 'completed' });
  expect(show).toHaveBeenLastCalledWith('Heard: “Add drums.”');
  feedback.dispose();
  show.mockClear();
  vi.advanceTimersByTime(5000);
  expect(show).not.toHaveBeenCalled();
});

function setupDeliveryQueue() {
  const deliver = vi.fn<(text: string) => Promise<VoiceDelivery>>();
  const callbacks = { pending: vi.fn(), accepted: vi.fn(), failed: vi.fn() };
  const queue = createVoiceDeliveryQueue({ deliver, ...callbacks });
  return { queue, deliver, ...callbacks };
}

it('waits for each accepted delivery before sending the next phrase', async () => {
  const { queue, deliver, pending, accepted, failed } = setupDeliveryQueue();
  const first = deferred<VoiceDelivery>();
  const second = deferred<VoiceDelivery>();
  deliver.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  queue.enqueue('Add bass.');
  queue.enqueue('Make it low.');
  await vi.advanceTimersByTimeAsync(0);
  expect(deliver.mock.calls).toEqual([['Add bass.']]);
  expect(accepted).not.toHaveBeenCalled();
  first.resolve({ status: 'accepted', id: 'turn-1' });
  await vi.advanceTimersByTimeAsync(0);
  expect(accepted.mock.calls).toEqual([['turn-1', 'Add bass.']]);
  expect(deliver.mock.calls).toEqual([['Add bass.'], ['Make it low.']]);
  second.resolve({ status: 'accepted', id: 'turn-2' });
  await vi.advanceTimersByTimeAsync(0);
  expect(accepted.mock.calls).toEqual([
    ['turn-1', 'Add bass.'],
    ['turn-2', 'Make it low.'],
  ]);
  expect(pending).toHaveBeenCalledTimes(2);
  expect(failed).not.toHaveBeenCalled();
  queue.dispose();
});

it('retains an unsent phrase and all later phrases until a single explicit retry succeeds', async () => {
  const { queue, deliver, failed, accepted } = setupDeliveryQueue();
  const retry = deferred<VoiceDelivery>();
  deliver
    .mockResolvedValueOnce({ status: 'not-sent' })
    .mockReturnValueOnce(retry.promise)
    .mockResolvedValue({ status: 'accepted', id: 'one-turn' });
  queue.enqueue('First.');
  queue.enqueue('Second.');
  await vi.advanceTimersByTimeAsync(0);
  expect(failed).toHaveBeenCalledExactlyOnceWith('First.', false);
  queue.enqueue('Third.');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(deliver.mock.calls).toEqual([['First.']]);
  expect(accepted).not.toHaveBeenCalled();
  queue.retry();
  queue.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(deliver.mock.calls).toEqual([['First.'], ['First.']]);
  retry.resolve({ status: 'accepted', id: 'one-turn' });
  await vi.advanceTimersByTimeAsync(0);
  expect(deliver.mock.calls).toEqual([['First.'], ['First.'], ['Second.'], ['Third.']]);
  expect(accepted.mock.calls).toEqual([
    ['one-turn', 'First.'],
    ['one-turn', 'Second.'],
    ['one-turn', 'Third.'],
  ]);
  queue.dispose();
});

it.each(['unknown', 'rejection'] as const)(
  'treats %s delivery as uncertain and waits for a manual retry',
  async (result) => {
    const { queue, deliver, failed, accepted } = setupDeliveryQueue();
    if (result === 'unknown') deliver.mockResolvedValueOnce({ status: 'unknown' });
    else deliver.mockRejectedValueOnce(new Error('Uncertain mocked delivery'));
    queue.enqueue('Hold the chord.');
    await vi.advanceTimersByTimeAsync(0);
    expect(failed).toHaveBeenCalledExactlyOnceWith('Hold the chord.', true);
    queue.enqueue('Then drums.');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(deliver).toHaveBeenCalledOnce();
    expect(accepted).not.toHaveBeenCalled();
    queue.dispose();
  },
);

it.each(['accepted', 'unknown'] as const)(
  'ignores a late %s acknowledgement and queued work after disposal',
  async (status) => {
    const { queue, deliver, accepted, failed } = setupDeliveryQueue();
    const response = deferred<VoiceDelivery>();
    deliver.mockReturnValueOnce(response.promise);
    queue.enqueue('Add violin.');
    queue.enqueue('Then cello.');
    await vi.advanceTimersByTimeAsync(0);
    queue.dispose();
    response.resolve(status === 'accepted' ? { status, id: 'stale' } : { status });
    queue.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(deliver).toHaveBeenCalledOnce();
    expect(accepted).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  },
);

it('stops following the previous voice turn and cancels its dismissal timer while delivery is pending', () => {
  const show = vi.fn();
  const feedback = createVoiceFeedback(show);
  feedback.heard('old', 'Write a melody.');
  vi.advanceTimersByTime(3000);
  feedback.pending();
  show.mockClear();
  feedback.receive({ id: 'old', kind: 'activity', text: 'Stale progress' });
  feedback.receive({ id: 'old', kind: 'done', status: 'completed' });
  vi.advanceTimersByTime(5000);
  expect(show).not.toHaveBeenCalled();
  feedback.heard('new', 'Use piano.');
  feedback.receive({ id: 'new', kind: 'activity', text: 'Writing piano' });
  expect(show).toHaveBeenLastCalledWith('Writing piano');
  feedback.dispose();
});
