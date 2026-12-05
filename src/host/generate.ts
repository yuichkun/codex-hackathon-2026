// Generate one instrumental take in the Electron host. Only the inference request carries
// credentials and a prompt. The resulting WAV is imported through the current project's storage.
import { CHANNELS, type GenerateRequest, type GenerateResult } from './api.ts';
import type { HostContext } from './context.ts';
import { prepareGeneratedAudio, type IsCurrentProject } from './storage.ts';

export type GenerateProvider = (input: {
  prompt: string;
  durationSec: number;
  signal?: AbortSignal;
}) => Promise<{ bytes: Uint8Array; service: string }>;

const service = 'fal-ai/ace-step';
const mediaHosts = new Set(['fal.media', 'v3.fal.media', 'v3b.fal.media']);
const maxMetadataBytes = 64 * 1024;
// Includes four minutes of 48 kHz stereo audio at 32 bits per sample.
const maxWaveBytes = 96 * 1024 * 1024;
const missingKey = 'FAL_KEY is not set. Set it in the shell that runs vp run app.';

class GenerationError extends Error {}

function validateInput(prompt: string, durationSec: number): void {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4096) {
    throw new GenerationError('Describe the sound in 1 to 4096 characters.');
  }
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new GenerationError('Choose a loop with a positive duration.');
  }
}

function downloadURL(value: unknown): URL {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  if (url && url.protocol === 'https:' && !url.username && !url.password && !url.port) {
    const falMedia = mediaHosts.has(url.hostname) && url.pathname.startsWith('/files/');
    const falBucket =
      url.hostname === 'storage.googleapis.com' && url.pathname.startsWith('/falserverless/');
    if (falMedia || falBucket) return url;
  }
  throw new GenerationError('The generation service returned an unapproved audio URL.');
}

async function readBody(response: Response, limit: number, prefixOnly = false): Promise<Buffer> {
  if (!prefixOnly && Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {});
    throw new GenerationError('The generation service response is too large.');
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        if (!prefixOnly) throw new GenerationError('The generation service response is too large.');
        chunks.push(value.subarray(0, limit - size));
        size = limit;
        break;
      }
      chunks.push(value);
      size += value.byteLength;
      if (prefixOnly && size === limit) break;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

// A reflected credential can cross the end of the excerpt. Mask its visible prefix too.
function errorExcerpt(text: string, hidden: string[]): string {
  const prefix = text.slice(0, 200);
  let result = '';
  for (let index = 0; index < prefix.length;) {
    const rest = prefix.slice(index);
    const match = hidden.find((value) => rest.startsWith(value) || value.startsWith(rest));
    if (match) {
      result += '[redacted]';
      index += match.length;
    } else {
      result += prefix[index];
      index++;
    }
  }
  return result.slice(0, 200);
}

export function falAceStep(options: { key: string; fetch?: typeof fetch }): GenerateProvider {
  const request = options.fetch ?? fetch;
  return async ({ prompt, durationSec, signal }) => {
    if (!options.key) throw new GenerationError(missingKey);
    validateInput(prompt, durationSec);
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 120_000);
    const sharedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const transport: RequestInit = {
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: sharedSignal,
    };
    async function checked(response: Response): Promise<Response> {
      if (response.ok) return response;
      const prefix = await readBody(response, 2048, true);
      const detail = errorExcerpt(prefix.toString('utf8'), [options.key, prompt]);
      throw new GenerationError(
        `Generation service HTTP ${response.status}${detail ? ': ' + detail : ''}`,
      );
    }
    try {
      sharedSignal.throwIfAborted();
      const metadata = await checked(
        await request('https://fal.run/fal-ai/ace-step', {
          ...transport,
          method: 'POST',
          headers: { Authorization: `Key ${options.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tags: prompt,
            lyrics: '[inst]',
            duration: Math.max(5, Math.min(240, durationSec)),
          }),
        }),
      );
      const result: { audio?: { url?: unknown } } | null = JSON.parse(
        (await readBody(metadata, maxMetadataBytes)).toString('utf8'),
      );
      const url = downloadURL(result?.audio?.url);
      const response = await checked(await request(url.href, { ...transport, method: 'GET' }));
      const bytes = await readBody(response, maxWaveBytes);
      return { bytes, service };
    } catch (error) {
      if (controller.signal.aborted)
        throw new GenerationError('Generation timed out after 120 seconds.');
      if (signal?.aborted) throw new GenerationError('Generation was canceled.');
      if (error instanceof GenerationError) throw error;
      // Transport and parser errors can include a signed URL or a snippet of the request.
      throw new GenerationError('Could not read the generation service response.');
    } finally {
      clearTimeout(deadline);
      controller.abort();
    }
  };
}

// Capture the credential before the host starts engines or tools that inherit its environment.
export function takeFalProvider(
  env: NodeJS.ProcessEnv,
  fetch?: typeof globalThis.fetch,
): GenerateProvider | null {
  const key = env.FAL_KEY ?? '';
  delete env.FAL_KEY;
  return key ? falAceStep({ key, fetch }) : null;
}

export function register(
  context: HostContext,
  isCurrentProject: IsCurrentProject,
  provider: GenerateProvider | null,
): void {
  let busy = false;
  context.ipcMain.handle(
    CHANNELS.generate,
    async (
      event,
      request: GenerateRequest,
      includePlaybackBytes?: unknown,
    ): Promise<GenerateResult & { bytes?: Uint8Array }> => {
      const page = context.window()?.webContents;
      const frame = event.senderFrame;
      if (!page || !frame || event.sender !== page || frame !== page.mainFrame) {
        throw new Error('Generation is only available in the project editor.');
      }
      if (!provider) throw new Error(missingKey);
      if (
        !request ||
        typeof request.project !== 'string' ||
        !isCurrentProject(page, request.project)
      ) {
        throw new Error('Save or open the project before generating audio.');
      }
      const { project, prompt, durationSec } = request;
      validateInput(prompt, durationSec);
      if (busy) throw new Error('Generation is already in progress.');
      busy = true;
      try {
        function verifyStillCurrent() {
          if (
            context.window()?.webContents !== page ||
            page?.mainFrame !== frame ||
            !isCurrentProject(event.sender, project)
          ) {
            throw new Error('The project changed during generation.');
          }
        }
        const save = await prepareGeneratedAudio(context.paths.library, project);
        verifyStillCurrent();
        const result = await provider({ prompt, durationSec });
        verifyStillCurrent();
        const audio = await save(result.bytes);
        if (includePlaybackBytes !== true) return { audio, service: result.service };
        verifyStillCurrent();
        // A small Node Buffer can share its backing allocation with other host data.
        const { bytes } = result;
        const playback =
          bytes.byteLength === bytes.buffer.byteLength ? bytes : Uint8Array.from(bytes);
        return { audio, service: result.service, bytes: playback };
      } finally {
        busy = false;
      }
    },
  );
}
