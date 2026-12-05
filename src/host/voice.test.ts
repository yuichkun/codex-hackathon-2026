// Tests the voice IPC boundary and credential lifetime without microphone or network access.
import { expect, it, vi } from 'vite-plus/test';
import { CHANNELS } from './api.ts';
import type { HostContext } from './context.ts';
import { createVoice, register } from './voice.ts';

it('remains off with instructions when the host has no key and makes no request', async () => {
  const request = vi.fn<typeof fetch>();
  const voice = createVoice(' ', request);
  expect(await voice.status()).toEqual({
    state: 'off',
    detail: 'Set OPENAI_API_KEY on the Mac to enable voice input.',
  });
  await expect(voice.token()).rejects.toThrow('Set OPENAI_API_KEY');
  expect(request).not.toHaveBeenCalled();
});

it('requests a fresh short-lived transcription credential only on demand', async () => {
  const response = (value: string) =>
    Response.json({ value, expires_at: Math.floor(Date.now() / 1000) + 60 });
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response('mock session one'))
    .mockResolvedValueOnce(response('mock session two'));
  const voice = createVoice('test-only host credential', request);
  expect(await voice.status()).toEqual({ state: 'ready' });
  expect(request).not.toHaveBeenCalled();
  expect(await voice.token()).toBe('mock session one');
  expect(await voice.token()).toBe('mock session two');
  expect(request).toHaveBeenCalledTimes(2);
  const [url, options] = request.mock.calls[0]!;
  expect(url).toBe('https://api.openai.com/v1/realtime/client_secrets');
  expect(options).toMatchObject({
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer test-only host credential' },
  });
  expect(JSON.parse(String(options?.body))).toEqual({
    expires_after: { anchor: 'created_at', seconds: 60 },
    session: {
      type: 'transcription',
      audio: {
        input: {
          transcription: { model: 'gpt-4o-mini-transcribe' },
          turn_detection: { type: 'server_vad' },
        },
      },
    },
  });
});

it('rejects expired, malformed and unsuccessful responses without leaking upstream details', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ value: 'expired', expires_at: 1 }))
    .mockResolvedValueOnce(Response.json({ value: 'missing expiry' }))
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(new Response('sensitive detail', { status: 401 }))
    .mockRejectedValueOnce(new Error('sensitive detail'));
  const voice = createVoice('test-only host credential', request);
  for (let i = 0; i < 5; i++) {
    await expect(voice.token()).rejects.toThrow(
      'Could not start voice input. Try again or type your request.',
    );
  }
});

it('accepts only the project document in the main frame of the current window', async () => {
  const url = 'http://127.0.0.1:5173/';
  vi.stubEnv('APP_URL', url);
  try {
    const frame = { url };
    const page = { mainFrame: frame };
    const handle = vi.fn<HostContext['ipcMain']['handle']>();
    const voice = { status: vi.fn(), token: vi.fn().mockResolvedValue('mock session') };
    const context = {
      ipcMain: { handle },
      window: () => ({ webContents: page }),
      paths: { repo: '/app', library: '/library' },
    };
    register(context as unknown as HostContext, voice);
    const [channel, dispatch] = handle.mock.calls[0]!;
    expect(channel).toBe(CHANNELS.voice);
    const call = (sender: unknown, senderFrame: unknown) =>
      dispatch({ sender, senderFrame } as Parameters<typeof dispatch>[0], 'token');
    expect(() => call({}, frame)).toThrow('Only the project window');
    expect(() => call(page, { url })).toThrow('Only the project window');
    frame.url = 'https://example.invalid/';
    expect(() => call(page, frame)).toThrow('Only the project window');
    expect(voice.token).not.toHaveBeenCalled();
    frame.url = url;
    expect(await call(page, frame)).toBe('mock session');
  } finally {
    vi.unstubAllEnvs();
  }
});
