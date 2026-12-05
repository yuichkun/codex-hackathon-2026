// Restyle a track render in the Electron host. Only the inference request carries the
// instrumental take, prompt and credential. The result goes through project storage.
import { CHANNELS, type GenerateRequest, type GenerateResult } from './api.ts';
import type { HostContext } from './context.ts';
import {
  createRenderSources,
  maxRenderSourceBytes,
  prepareGeneratedAudio,
  renderedDuration,
  type IsCurrentProject,
} from './storage.ts';

type Controls =
  | { kind: 'cover'; strength: number; bpm?: number }
  | { kind: 'repaint'; startSec: number; endSec: number };
type ProviderInput = Controls & { source: Uint8Array; prompt: string; signal?: AbortSignal };
export type GenerateProvider = (
  input: ProviderInput,
) => Promise<{ bytes: Uint8Array; service: string }>;

const mediaHosts = new Set(['fal.media', 'v3.fal.media', 'v3b.fal.media']);
const maxMetadataBytes = 64 * 1024;
// Cap decompressed download bytes for both MP3 and WAV responses.
const maxAudioBytes = 96 * 1024 * 1024;
const missingKey = 'FAL_KEY is not set. Set it in the shell that runs vp run app.';

class GenerationError extends Error {}

function restyleControls(input: GenerateRequest | ProviderInput): Controls {
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 4096) {
    throw new GenerationError('Describe the sound in 1 to 4096 characters.');
  }
  if (input.kind === 'cover') {
    const strength = input.strength === undefined ? 1 : input.strength;
    if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
      throw new GenerationError('Cover strength must be between 0 and 1.');
    }
    if (input.bpm === undefined) return { kind: 'cover', strength };
    if (!Number.isFinite(input.bpm) || input.bpm <= 0) {
      throw new GenerationError('Choose a positive project tempo.');
    }
    return { kind: 'cover', strength, bpm: Math.max(30, Math.min(300, Math.round(input.bpm))) };
  }
  if (input.kind !== 'repaint') throw new GenerationError('Choose Cover or Repaint.');
  if (
    !Number.isFinite(input.startSec) ||
    !Number.isFinite(input.endSec) ||
    input.startSec < 0 ||
    input.endSec <= input.startSec
  ) {
    throw new GenerationError('Choose a loop overlapping the selected region.');
  }
  return { kind: 'repaint', startSec: input.startSec, endSec: input.endSec };
}

// Keep the provider's representation of the render in one place.
function sourceAudioURL(bytes: Uint8Array): string {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > maxRenderSourceBytes
  ) {
    throw new GenerationError('The rendered source is empty or too large.');
  }
  const seconds = renderedDuration(bytes);
  if (!(seconds > 0 && seconds <= 60))
    throw new GenerationError('Select a valid WAV up to 60 seconds long.');
  return (
    'data:audio/wav;base64,' +
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  );
}

function downloadURL(value: unknown, hidden: string[]): URL {
  const url = typeof value === 'string' && value.length <= 8192 ? URL.parse(value) : null;
  if (url && url.protocol === 'https:' && !url.username && !url.password && !url.port) {
    const falMedia = mediaHosts.has(url.hostname) && url.pathname.startsWith('/files/');
    const falBucket =
      url.hostname === 'storage.googleapis.com' && url.pathname.startsWith('/falserverless/');
    if ((falMedia || falBucket) && !url.hash) {
      // A provider can return a signed media URL. Keep its signature, but never forward
      // an echoed input or credential as a path component or query parameter.
      const parts = [
        ...url.pathname.split('/').map(decodeURIComponent),
        ...url.searchParams.keys(),
        ...url.searchParams.values(),
      ];
      const echoed = parts.some(
        (part) =>
          /data:audio|source_audio_url/i.test(part) ||
          hidden.some((secret) => part === secret || (secret.length >= 8 && part.includes(secret))),
      );
      if (!echoed) return url;
    }
  }
  throw new GenerationError('The generation service returned an unapproved audio URL.');
}

// Some CDNs use a generic binary MIME type. Storage verifies complete WAV or MP3 frames
// from the bytes before choosing the suffix; an explicit non-audio type is never imported.
function audioFormat(contentType: unknown): 'mp3' | 'wav' | undefined {
  if (contentType == null || contentType === '') return;
  if (typeof contentType === 'string') {
    switch (contentType.split(';')[0]?.trim().toLowerCase()) {
      case 'application/octet-stream':
        return;
      case 'audio/mp3':
      case 'audio/mpga':
      case 'audio/mpeg':
        return 'mp3';
      case 'audio/wave':
      case 'audio/x-wav':
      case 'audio/vnd.wave':
      case 'audio/wav':
        return 'wav';
    }
  }
  throw new GenerationError('The generation service returned an unsupported audio format.');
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
  // Some validation responses echo the entire input, including the encoded audio. Do not
  // expose that response, even when it used a different escaping for the field's value.
  if (
    /source_audio_url|data(?::|%3a)audio|base64/i.test(text) ||
    Array.from(text).some((char) => char < ' ' && !['\r', '\n', '\t'].includes(char))
  )
    return '[redacted]';
  let result = '';
  for (let index = 0; index < text.length && result.length < 200;) {
    const rest = text.slice(index);
    const match =
      hidden.find((value) => rest.startsWith(value) || value.startsWith(rest)) ??
      /^[A-Za-z0-9+/_-]{24,}={0,2}/.exec(rest)?.[0];
    if (match) {
      result += '[redacted]';
      index += match.length;
    } else {
      result += text[index];
      index++;
    }
  }
  return result.slice(0, 200);
}

export function falAceStep(options: { key: string; fetch?: typeof fetch }): GenerateProvider {
  const request = options.fetch ?? fetch;
  return async (input) => {
    const { prompt, signal } = input;
    if (!options.key) throw new GenerationError(missingKey);
    const controls = restyleControls(input);
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 180_000);
    const sharedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const transport: RequestInit = {
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: sharedSignal,
    };
    const service = 'fal-ai/ace-step-1.5/' + controls.kind;
    let source = '';
    async function checked(response: Response): Promise<Response> {
      if (response.ok) return response;
      const prefix = await readBody(response, 2048, true);
      const detail = errorExcerpt(prefix.toString('utf8'), [
        options.key,
        prompt,
        JSON.stringify(prompt).slice(1, -1),
        source,
        source.slice('data:audio/wav;base64,'.length),
      ]);
      throw new GenerationError(
        `Generation service HTTP ${response.status}${detail ? ': ' + detail : ''}`,
      );
    }
    try {
      sharedSignal.throwIfAborted();
      source = sourceAudioURL(input.source);
      const metadata = await checked(
        await request('https://fal.run/' + service, {
          ...transport,
          method: 'POST',
          headers: { Authorization: `Key ${options.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source_audio_url: source,
            prompt,
            lyrics: '[Instrumental]',
            ...(controls.kind === 'cover'
              ? { cover_strength: controls.strength, bpm: controls.bpm }
              : { start_time: controls.startSec, end_time: controls.endSec, repaint_strength: 1 }),
          }),
        }),
      );
      const result: { audio?: string | { url?: unknown; content_type?: unknown } } | null =
        JSON.parse((await readBody(metadata, maxMetadataBytes)).toString('utf8'));
      const audio = result?.audio;
      const declared = audioFormat(typeof audio === 'object' ? audio?.content_type : undefined);
      const url = downloadURL(typeof audio === 'string' ? audio : audio?.url, [
        options.key,
        prompt,
        source.slice('data:audio/wav;base64,'.length, 'data:audio/wav;base64,'.length + 32),
      ]);
      const response = await checked(await request(url.href, { ...transport, method: 'GET' }));
      const downloaded = audioFormat(response.headers.get('content-type'));
      if (declared && downloaded && declared !== downloaded)
        throw new GenerationError('The audio format changed during download.');
      const bytes = await readBody(response, maxAudioBytes);
      const format = declared ?? downloaded;
      if (format && (format === 'wav') !== (bytes.toString('latin1', 0, 4) === 'RIFF'))
        throw new GenerationError('The audio file does not match its reported format.');
      return { bytes, service };
    } catch (error) {
      if (controller.signal.aborted)
        throw new GenerationError('Generation timed out after 180 seconds.');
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
  const sources = createRenderSources(context.paths.library, context.paths.repo);
  let busy = false;
  context.ipcMain.handle(
    CHANNELS.generate,
    async (
      event,
      request: GenerateRequest | 'prepareSource' | 'discardSource',
      projectName?: unknown,
      sourceOrDuration?: unknown,
      pendingNative?: unknown,
    ): Promise<GenerateResult | { source: string; file: string } | void> => {
      const page = context.window()?.webContents;
      const frame = event.senderFrame;
      if (!page || !frame || event.sender !== page || frame !== page.mainFrame) {
        throw new Error('Generation is only available in the project editor.');
      }
      if (request === 'discardSource') {
        if (
          typeof projectName !== 'string' ||
          typeof sourceOrDuration !== 'string' ||
          (pendingNative !== undefined && typeof pendingNative !== 'boolean')
        )
          throw new Error('Invalid render source.');
        return sources.discard(frame, projectName, sourceOrDuration, pendingNative);
      }
      if (!provider) throw new Error(missingKey);
      const project = request === 'prepareSource' ? projectName : request?.project;
      if (typeof project !== 'string' || !isCurrentProject(page, project)) {
        throw new Error('Save or open the project before generating audio.');
      }
      const verifyStillCurrent = () => {
        if (
          context.window()?.webContents !== page ||
          page.mainFrame !== frame ||
          !isCurrentProject(page, project)
        )
          throw new Error('The project changed during generation.');
      };
      if (request === 'prepareSource') {
        if (
          typeof sourceOrDuration !== 'number' ||
          !Number.isFinite(sourceOrDuration) ||
          sourceOrDuration <= 0
        )
          throw new Error('Choose a region with a positive duration.');
        const grant = await sources.reserve(frame, project, sourceOrDuration);
        try {
          verifyStillCurrent();
          return grant;
        } catch (error) {
          await sources.discard(frame, project, grant.source);
          throw error;
        }
      }
      if (busy) throw new Error('Generation is already in progress.');
      busy = true;
      try {
        const controls = restyleControls(request);
        const save = await prepareGeneratedAudio(context.paths.library, project);
        const source = await sources.consume(
          frame,
          project,
          request.source,
          controls.kind === 'repaint' ? controls.endSec : undefined,
        );
        verifyStillCurrent();
        const duration = renderedDuration(source);
        const result = await provider({ ...controls, prompt: request.prompt, source });
        verifyStillCurrent();
        const audio = await save(result.bytes, duration);
        return { audio, service: result.service };
      } finally {
        busy = false;
        await sources.discardActive(frame, project, request.source);
      }
    },
  );
}
