// The Mac host mints a fresh transcription credential for the project window.
// The API key and the credential response stay in this process.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHANNELS, type HostVoice } from './api.ts';
import type { HostContext } from './context.ts';

const lifetimeSeconds = 60;
const setup = 'Set OPENAI_API_KEY on the Mac to enable voice input.';

export function createVoice(key: string | undefined, request: typeof fetch = fetch): HostVoice {
  const apiKey = key?.trim();
  return {
    async status() {
      return apiKey ? { state: 'ready' } : { state: 'off', detail: setup };
    },
    async token() {
      if (!apiKey) throw new Error(setup);
      try {
        const response = await request('https://api.openai.com/v1/realtime/client_secrets', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            expires_after: { anchor: 'created_at', seconds: lifetimeSeconds },
            session: {
              type: 'transcription',
              audio: {
                input: {
                  transcription: { model: 'gpt-4o-mini-transcribe' },
                  turn_detection: { type: 'server_vad' },
                },
              },
            },
          }),
        });
        if (response.ok) {
          const secret = (await response.json()) as { value?: unknown; expires_at?: unknown };
          if (
            typeof secret?.value === 'string' &&
            secret.value.trim() &&
            secret.value !== apiKey &&
            typeof secret.expires_at === 'number' &&
            secret.expires_at > Date.now() / 1000
          ) {
            return secret.value;
          }
        }
      } catch {
        // Upstream messages may contain request details. Expose only the fixed error below.
      }
      throw new Error('Could not start voice input. Try again or type your request.');
    },
  };
}

export function register(context: HostContext, voice = createVoice(process.env.OPENAI_API_KEY)) {
  const url =
    process.env.APP_URL || pathToFileURL(join(context.paths.repo, 'dist/index.html')).href;
  const projectDocument = new URL(url).href.split('#')[0];
  context.ipcMain.handle(CHANNELS.voice, (event, method: unknown) => {
    const page = context.window()?.webContents;
    const frame = event.senderFrame;
    if (
      !page ||
      event.sender !== page ||
      !frame ||
      frame !== page.mainFrame ||
      frame.url.split('#')[0] !== projectDocument
    ) {
      throw new Error('Only the project window can use voice input.');
    }
    if (method === 'status') return voice.status();
    if (method === 'token') return voice.token();
    throw new Error('Unknown voice input method.');
  });
}
