// Exercise both hops of generation using in-memory HTTP responses. Host tests use an
// isolated library and a fake editor; the provider never needs a real credential or network.
import { mkdtemp, readFile, readdir, rename, rm, symlink } from 'node:fs/promises';
import type { WebContents } from 'electron';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { demoProject } from '../core/fixtures.ts';
import { Samples } from '../engine/fake/render.ts';
import { compilePlan } from '../engine/plan.ts';
import { CHANNELS } from './api.ts';
import type { HostContext } from './context.ts';
import { createElectronHost } from './electron-client.ts';
import { falAceStep, register, takeFalProvider, type GenerateProvider } from './generate.ts';
import {
  createStorage,
  prepareGeneratedAudio,
  register as registerStorage,
  type IsCurrentProject,
} from './storage.ts';

const dummy = 'unit-test-placeholder';
const prompt = 'mock instrumental';
const mediaURL = 'https://v3b.fal.media/files/tests/mock.wav';
const input = { prompt, durationSec: 8 };
const request = { ...input, project: 'Song' };

function silentWave() {
  const bytes = Buffer.alloc(46);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(2, 40);
  return bytes;
}

function setupFetch() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  return { fetch, generate: falAceStep({ key: dummy, fetch }) };
}

describe('ACE-Step requests', () => {
  it.each([
    [2, 5],
    [8.25, 8.25],
    [300, 240],
  ])('sends %s seconds as %s', async (durationSec, duration) => {
    const { fetch, generate } = setupFetch();
    fetch.mockResolvedValueOnce(Response.json({ audio: { url: mediaURL } }));
    fetch.mockResolvedValueOnce(new Response(silentWave()));
    const generated = await generate({ prompt, durationSec });
    expect(generated.service).toBe('fal-ai/ace-step');
    expect(generated.bytes).toEqual(silentWave());
    expect(fetch).toHaveBeenCalledTimes(2);
    const [[postURL, post], [getURL, get]] = [fetch.mock.calls[0]!, fetch.mock.calls[1]!];
    expect(postURL).toBe('https://fal.run/fal-ai/ace-step');
    expect(post).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(new Headers(post!.headers).get('Authorization')).toBe('Key ' + dummy);
    expect(new Headers(post!.headers).get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(post!.body))).toEqual({ tags: prompt, lyrics: '[inst]', duration });
    expect(getURL).toBe(mediaURL);
    expect(get).toMatchObject({
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    expect(get!.body).toBeUndefined();
    expect([...new Headers(get!.headers)]).toEqual([]);
    expect(get!.signal).toBe(post!.signal);
  });

  it('accepts the provider bucket from the model documentation', async () => {
    const { fetch, generate } = setupFetch();
    const url = 'https://storage.googleapis.com/falserverless/example_outputs/mock.wav';
    fetch.mockResolvedValueOnce(Response.json({ audio: { url } }));
    fetch.mockResolvedValueOnce(new Response(silentWave()));
    await generate(input);
    expect(fetch.mock.calls[1]?.[0]).toBe(url);
  });

  it.each([
    'http://v3.fal.media/files/loop.wav',
    'https://other.fal.media/files/loop.wav',
    'https://v3.fal.media/private',
    'https://v3.fal.media:8444/files/loop.wav',
    'https://name@v3.fal.media/files/loop.wav',
    'https://storage.googleapis.com/unrelated/loop.wav',
    'https://v3.fal.media.example/files/loop.wav',
    'https://127.0.0.1/loop.wav',
    'file:///tmp/loop.wav',
    undefined,
  ])('rejects unapproved media destinations before downloading (%s)', async (url) => {
    const { fetch, generate } = setupFetch();
    fetch.mockResolvedValueOnce(Response.json({ audio: { url } }));
    await expect(generate(input)).rejects.toThrow('unapproved');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('refuses redirects at either hop (download=%s)', async (download) => {
    const { fetch, generate } = setupFetch();
    if (download) fetch.mockResolvedValueOnce(Response.json({ audio: { url: mediaURL } }));
    fetch.mockResolvedValueOnce(Response.redirect('https://example.invalid/blocked', 307));
    await expect(generate(input)).rejects.toThrow('HTTP 307');
    expect(fetch).toHaveBeenCalledTimes(download ? 2 : 1);
    expect(fetch.mock.calls.every(([, init]) => init?.redirect === 'manual')).toBe(true);
  });

  it('reports bounded HTTP errors without the key or prompt', async () => {
    const { fetch, generate } = setupFetch();
    fetch.mockResolvedValueOnce(
      new Response('quota ' + dummy + ' ' + prompt + ' ' + 'x'.repeat(4000), { status: 429 }),
    );
    const failure = generate(input);
    await expect(failure).rejects.toThrow('HTTP 429: quota');
    const message = await failure.then(
      () => '',
      (error: Error) => error.message,
    );
    expect(message).not.toContain(dummy);
    expect(message).not.toContain(prompt);
    expect(message.length).toBeLessThanOrEqual('Generation service HTTP 429: '.length + 200);
  });

  it('redacts a reflected key even when only its first characters fit in the excerpt', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const partial = 'dummy-prefix';
    const key = partial + 'x'.repeat(2400);
    fetch.mockResolvedValueOnce(new Response('quota '.padEnd(185, '.') + key, { status: 400 }));
    const failure = falAceStep({ key, fetch })(input);
    await expect(failure).rejects.toThrow('HTTP 400: quota');
    await expect(failure).rejects.not.toThrow(partial);
  });

  it('captures only the inference credential and removes it from the child process environment', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const env = { FAL_KEY: dummy, LIBRARY_DIR: '/dummy' };
    const generate = takeFalProvider(env, fetch)!;
    expect(env).toEqual({ LIBRARY_DIR: '/dummy' });
    fetch.mockResolvedValueOnce(Response.json({ audio: { url: mediaURL } }));
    fetch.mockResolvedValueOnce(new Response(silentWave()));
    await generate(input);
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get('authorization')).toBe('Key ' + dummy);
    expect([...new Headers(fetch.mock.calls[1]![1]!.headers)]).toEqual([]);
    const absent = takeFalProvider(env, fetch);
    expect(absent).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('caps streamed metadata and oversized declared WAV sizes', async () => {
    const { fetch, generate } = setupFetch();
    fetch.mockResolvedValueOnce(new Response('x'.repeat(64 * 1024 + 1)));
    await expect(generate(input)).rejects.toThrow('too large');
    fetch.mockResolvedValueOnce(Response.json({ audio: { url: mediaURL } }));
    fetch.mockResolvedValueOnce(
      new Response('small', { headers: { 'Content-Length': '1000000000' } }),
    );
    await expect(generate(input)).rejects.toThrow('too large');
  });

  it('stops a chunked WAV that exceeds the cap despite a small content-length', async () => {
    const { fetch, generate } = setupFetch();
    fetch.mockResolvedValueOnce(Response.json({ audio: { url: mediaURL } }));
    const block = new Uint8Array(1024 * 1024);
    const cancel = vi.fn();
    fetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(stream) {
            stream.enqueue(block);
          },
          cancel,
        }),
        { headers: { 'Content-Length': '44' } },
      ),
    );
    await expect(generate(input)).rejects.toThrow('too large');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('applies one 120-second deadline across inference and download', async () => {
    vi.useFakeTimers();
    const { fetch, generate } = setupFetch();
    try {
      fetch.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 90_000));
        return Response.json({ audio: { url: mediaURL } });
      });
      fetch.mockImplementationOnce(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), {
              once: true,
            });
          }),
      );
      const timeout = expect(generate(input)).rejects.toThrow('120 seconds');
      await vi.advanceTimersByTimeAsync(119_999);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[1]![1]!.signal!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await timeout;
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses invalid input, pre-aborted calls and missing credentials before a request', async () => {
    const { fetch, generate } = setupFetch();
    await expect(generate({ ...input, prompt: '  ' })).rejects.toThrow('Describe');
    await expect(generate({ ...input, durationSec: NaN })).rejects.toThrow('duration');
    await expect(generate({ ...input, signal: AbortSignal.abort() })).rejects.toThrow('canceled');
    await expect(falAceStep({ key: '', fetch })(input)).rejects.toThrow('FAL_KEY is not set.');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('generation IPC', () => {
  let library: string;
  beforeEach(async () => {
    library = await mkdtemp(join(tmpdir(), 'generate-audio-'));
    await createStorage(library).saveProject('Song', demoProject);
  });
  afterEach(async () => {
    await rm(library, { force: true, recursive: true });
  });

  function host(
    provider: GenerateProvider | null,
    current: IsCurrentProject = (_sender, project) => project === 'Song',
  ) {
    const handle = vi.fn<HostContext['ipcMain']['handle']>();
    const mainFrame = {};
    const sender = { mainFrame };
    register(
      {
        ipcMain: { handle },
        window: () => ({ webContents: sender }),
        paths: { repo: '', library },
      } as unknown as HostContext,
      current,
      provider,
    );
    const [channel, handler] = handle.mock.calls[0]!;
    expect(channel).toBe(CHANNELS.generate);
    const event = { sender, senderFrame: mainFrame };
    return (data = request, ipc = event, playback?: unknown) =>
      handler(ipc as unknown as Parameters<typeof handler>[0], data, playback);
  }

  it('saves the verified WAV and returns its project-relative reference', async () => {
    const generate = host(async () => ({ bytes: silentWave(), service: 'mock' }));
    const { audio, service } = await generate();
    expect(service).toBe('mock');
    expect(audio.durationSec).toBe(1 / 8000);
    expect(audio.file).toMatch(/^audio\/gen-.+\.wav$/);
    expect(await readFile(join(library, 'projects', 'Song', audio.file))).toEqual(silentWave());
  });

  it('returns only the requested WAV bytes to the fallback player on explicit opt-in', async () => {
    const wav = silentWave();
    const pooled = Buffer.concat([wav, Buffer.from('unrelated mock data')]);
    const bytes = pooled.subarray(0, wav.length);
    const generate = host(async () => ({ bytes, service: 'mock' }));
    expect(await generate()).not.toHaveProperty('bytes');
    expect(await generate(request, undefined, 'true')).not.toHaveProperty('bytes');
    const result = await generate(request, undefined, true);
    expect(Buffer.from(result.bytes)).toEqual(wav);
    expect(result.bytes.buffer.byteLength).toBe(wav.length);
  });

  it('plays the generated WAV through the fallback decoder and skips the byte copy on native playback', async () => {
    const generate = host(async () => ({ bytes: silentWave(), service: 'mock' }));
    const storage = createStorage(library);
    const invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
      if (channel === CHANNELS.generate) {
        return generate(args[0] as typeof request, undefined, args[1]);
      }
      expect([channel, args[0]]).toEqual([CHANNELS.storage, 'pathOf']);
      return storage.pathOf(String(args[1]), String(args[2]));
    });
    const page = createElectronHost({ invoke, send: vi.fn(), on: () => () => {} });
    const generated = await page.generate!.generate(request);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.generate, request, true);
    expect(Object.keys(generated).sort()).toEqual(['audio', 'service']);
    const path = await page.storage.pathOf(request.project, generated.audio.file);
    const decodeAudioData = vi.fn(async (bytes: ArrayBuffer) => {
      expect(Buffer.from(bytes)).toEqual(silentWave());
      return { duration: generated.audio.durationSec } as AudioBuffer;
    });
    await new Samples({ sampleRate: 8000, decodeAudioData }).load(path);
    expect(decodeAudioData).toHaveBeenCalledOnce();
    page.engine!.send({ cmd: 'setPlan', plan: compilePlan(demoProject, { version: 1 }) });
    await page.generate!.generate(request);
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.generate, request, false);
  });

  it('rejects unrelated frames, projects and absent credentials with no disk changes', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const generate = host(falAceStep({ key: '', fetch }));
    await expect(generate(request, { sender: { mainFrame: {} }, senderFrame: {} })).rejects.toThrow(
      'editor',
    );
    await expect(generate({ ...request, project: 'Elsewhere' })).rejects.toThrow(
      'Save or open the project',
    );
    await expect(generate()).rejects.toThrow(
      'FAL_KEY is not set. Set it in the shell that runs vp run app.',
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(await readdir(join(library, 'projects', 'Song', 'audio'))).toEqual([]);
  });

  it('shows the missing-key message on a fresh, unsaved project', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const current = vi.fn<IsCurrentProject>().mockReturnValue(false);
    const generate = host(takeFalProvider({}, fetch), current);
    await expect(generate({ ...request, project: 'Unsaved' })).rejects.toThrow(
      'FAL_KEY is not set. Set it in the shell that runs vp run app.',
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
    expect(await readdir(join(library, 'projects'))).toEqual(['Song']);
  });

  it('rejects concurrent requests and discards a result when the project changes', async () => {
    let didStart!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      didStart = resolve;
    });
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let project = 'Song';
    const generate = host(
      async () => {
        didStart();
        await finished;
        return { bytes: silentWave(), service: 'mock' };
      },
      (_sender, name) => name === project,
    );
    const first = generate();
    await started;
    await expect(generate()).rejects.toThrow('already in progress');
    project = 'Other';
    finish();
    await expect(first).rejects.toThrow('project changed');
    expect(await readdir(join(library, 'projects', 'Song', 'audio'))).toEqual([]);
  });
});

describe('generation project storage', () => {
  let library: string;
  beforeEach(async () => {
    library = await mkdtemp(join(tmpdir(), 'generate-storage-'));
  });
  afterEach(async () => {
    await rm(library, { recursive: true, force: true });
  });

  it('authorizes only the current saved or loaded folder for each main frame', async () => {
    const handle = vi.fn<HostContext['ipcMain']['handle']>();
    const allowed = registerStorage({ paths: { library, repo: '' }, ipcMain: { handle } });
    const [, dispatch] = handle.mock.calls[0]!;
    const first = { mainFrame: {} } as WebContents;
    const second = { mainFrame: {} } as WebContents;
    const event = (sender: WebContents, senderFrame = sender.mainFrame) =>
      ({ sender, senderFrame }) as Parameters<typeof dispatch>[0];

    await dispatch(event(first), 'saveProject', 'Session A', demoProject);
    expect(allowed(first, 'Session A')).toBe(true);
    expect(allowed(second, 'Session A')).toBe(false);
    expect(allowed(first, demoProject.name)).toBe(false);
    await dispatch(event(first), 'saveProject', 'Session B', demoProject);
    expect(allowed(first, 'Session A')).toBe(false);
    expect(allowed(first, 'Session B')).toBe(true);

    await dispatch(event(second), 'listProjects');
    await dispatch(event(second), 'pathOf', 'Session A', 'project.json');
    await dispatch(event(second, {} as WebContents['mainFrame']), 'loadProject', 'Session A');
    expect(allowed(second, 'Session A')).toBe(false);
    await dispatch(event(second), 'loadProject', 'Session A');
    expect(allowed(second, 'Session A')).toBe(true);
    expect(await dispatch(event(second), 'loadProject', 'Missing')).toBeNull();
    expect(allowed(second, 'Missing')).toBe(false);
    expect(allowed(second, 'Session A')).toBe(true);
  });

  it('leaves the project unchanged on incomplete or unsupported generated WAVs', async () => {
    const storage = createStorage(library);
    const name = 'Existing';
    await storage.saveProject(name, demoProject);
    const save = await prepareGeneratedAudio(library, name);
    const audio = join(library, 'projects', name, 'audio');
    const truncated = silentWave();
    truncated.writeUInt32LE(truncated.length, 4);
    const empty = Buffer.from(truncated.subarray(0, 44));
    empty.writeUInt32LE(empty.length - 8, 4);
    empty.writeUInt32LE(0, 40);
    const unknown = silentWave();
    unknown.writeUInt16LE(0x9999, 20);
    const invalidPcm = silentWave();
    invalidPcm.writeUInt16LE(12, 34);
    const invalidFloat = silentWave();
    invalidFloat.writeUInt16LE(3, 20);
    const malformedExtension = silentWave();
    malformedExtension.writeUInt16LE(0xfffe, 20);
    for (const invalid of [
      Buffer.from('RIFF'),
      empty,
      truncated,
      unknown,
      invalidPcm,
      invalidFloat,
      malformedExtension,
    ]) {
      await expect(save(invalid)).rejects.toThrow(/WAV/i);
    }
    expect(await readdir(audio)).toEqual([]);
    expect(await storage.loadProject(name)).toEqual(demoProject);
    // Ordinary imports retain other encodings for the playback decoder.
    const imported = await storage.importAudio(name, { name: 'other.wav', bytes: unknown });
    expect(await readFile(await storage.pathOf(name, imported.file))).toEqual(unknown);
  });

  it.each([
    [1, 24],
    [3, 32],
    [3, 64],
  ])('reads extensible WAV format %i with %i-bit samples', async (format, bits) => {
    const storage = createStorage(library);
    await storage.saveProject('Song', demoProject);
    const save = await prepareGeneratedAudio(library, 'Song');
    const frameBytes = bits / 8;
    const file = Buffer.alloc(68 + frameBytes + (frameBytes % 2));
    silentWave().copy(file, 0, 0, 36);
    file.writeUInt32LE(file.length - 8, 4);
    file.writeUInt32LE(40, 16);
    file.writeUInt16LE(0xfffe, 20);
    file.writeUInt32LE(8000 * frameBytes, 28);
    file.writeUInt16LE(frameBytes, 32);
    file.writeUInt16LE(bits, 34);
    file.writeUInt16LE(22, 36);
    file.writeUInt16LE(bits, 38);
    file.writeUInt32LE(format, 44);
    file.write('00001000800000aa00389b71', 48, 'hex');
    file.write('data', 60);
    file.writeUInt32LE(frameBytes, 64);
    expect((await save(file)).durationSec).toBe(1 / 8000);
    file[48] = 0xff;
    await expect(save(file)).rejects.toThrow(/WAV/i);
  });

  it('rechecks the destination if the project folder was replaced while generating', async () => {
    const storage = createStorage(library);
    await storage.saveProject('Saved', demoProject);
    const save = await prepareGeneratedAudio(library, 'Saved');
    const project = join(library, 'projects', 'Saved');
    await rename(project, project + '-moved');
    await storage.saveProject('Saved', demoProject);
    await expect(save(new Uint8Array())).rejects.toThrow(/project folder changed/i);
    expect(await readdir(join(project, 'audio'))).toEqual([]);
  });

  it('refuses missing, traversing and symlinked project destinations before a request', async () => {
    const storage = createStorage(library);
    await storage.saveProject('Saved', demoProject);
    const project = join(library, 'projects', 'Saved');
    await symlink(project, join(library, 'projects', 'Alias'));
    for (const name of ['Alias', '../Saved', 'Missing']) {
      await expect(prepareGeneratedAudio(library, name)).rejects.toThrow();
    }
    const audio = join(project, 'audio');
    const save = await prepareGeneratedAudio(library, 'Saved');
    await rename(audio, audio + '-previous');
    await symlink(audio + '-previous', audio);
    await expect(prepareGeneratedAudio(library, 'Saved')).rejects.toThrow(/symbolic links/i);
    await expect(save(silentWave())).rejects.toThrow(/symbolic links/i);
    expect(await readdir(audio + '-previous')).toEqual([]);
  });
});
