// Owns one local Codex conversation and translates its turns into the page's HostAi events.
// Music tools run in the renderer. The child edits skills in the external library.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { TOOLS } from '../ai/tools.ts';
import { CHANNELS, type AiEvent, type AiStatus, type HostAi } from './api.ts';
import type { HostContext } from './context.ts';
import { toAiEvent } from './ai/events.ts';
import { PageTools, answerOtherRequest } from './ai/page-tools.ts';
import { Rpc } from './ai/rpc.ts';

type Fields = Record<string, unknown>;
type SendRequest = Parameters<HostAi['send']>[0];
type Launch = (cwd: string) => ChildProcessWithoutNullStreams;
type DispatchStatus = 'accepted' | 'not-sent' | 'unknown';
type Turn = {
  id: string;
  turnId?: string;
  starting?: Promise<DispatchStatus>;
  early: AiEventWithTurn[];
};
type AiEventWithTurn = { turnId: string; event: AiEvent };

function fields(value: unknown): Fields | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Fields;
}

function onlyLibrary(roots: unknown, cwd: string): boolean {
  return Array.isArray(roots) && roots.length === 1 && roots[0] === cwd;
}

// Check app-server's effective policy before enabling a turn, including after a resume.
function hasLibraryPolicy(response: Fields, cwd: string): boolean {
  const policy = fields(response.sandbox);
  // Codex 0.144 does not echo the thread's environments. Check them only when it does.
  const environments = fields(response.thread)?.environments;
  if (environments !== undefined) {
    if (!Array.isArray(environments) || environments.length !== 1) return false;
    const local = fields(environments[0]);
    if (
      local?.environmentId !== 'local' ||
      local.cwd !== cwd ||
      !onlyLibrary(local.runtimeWorkspaceRoots, cwd)
    )
      return false;
  }
  return (
    response.cwd === cwd &&
    response.approvalPolicy === 'never' &&
    onlyLibrary(response.runtimeWorkspaceRoots, cwd) &&
    policy?.type === 'workspaceWrite' &&
    policy.networkAccess === false &&
    policy.excludeTmpdirEnvVar === true &&
    policy.excludeSlashTmp === true &&
    Array.isArray(policy.writableRoots) &&
    policy.writableRoots.every((root) => root === cwd)
  );
}

function nestedId(object: unknown): string | undefined {
  const id = fields(object)?.id;
  return typeof id === 'string' ? id : undefined;
}
const detail = (error: unknown) => (error instanceof Error ? error.message : String(error));
const inputText = (text: string) => ({ type: 'text', text, text_elements: [] });
const localEnvironment = (cwd: string) => [
  { environmentId: 'local', cwd, runtimeWorkspaceRoots: [cwd] },
];
const launch: Launch = (cwd) => spawn('codex', ['app-server', '--listen', 'stdio://'], { cwd });

function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

// Resolve existing ancestors before creating a new library through a symlinked parent.
async function canonicalTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return join(await canonicalTarget(dirname(path)), basename(path));
  }
}

async function libraryPath(paths: HostContext['paths']): Promise<string> {
  const repo = await realpath(paths.repo);
  const target = await canonicalTarget(resolve(paths.library));
  const check = (path: string) => {
    if (within(repo, path) || within(path, repo)) {
      throw new Error('Set LIBRARY_DIR to a folder separate from the app repository.');
    }
  };
  check(target);
  await mkdir(target, { recursive: true });
  const library = await realpath(target);
  check(library);
  return library;
}

async function instructions(repo: string): Promise<string> {
  try {
    return await readFile(join(repo, 'src/ai/instructions.md'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return 'Use the music tools to compose together with the musician.';
  }
}

export function register(context: HostContext, spawnServer: Launch = launch): () => void {
  const tools = new PageTools(context);
  let rpc: Rpc | undefined;
  let status: AiStatus = { state: 'starting' };
  let connecting: Promise<void> | undefined;
  let cwd: string;
  let threadId: string | undefined;
  // The models the account can use, and the one the person chose (default: the account's own default).
  let models: { id: string; name: string }[] = [];
  let model: string | undefined;
  let active: Turn | undefined;
  let disposed = false;
  let mayRestart = true;
  let restart: NodeJS.Timeout | undefined;

  function publish(channel: string, payload: AiStatus | AiEvent) {
    const page = context.window()?.webContents;
    if (page && !page.isDestroyed()) page.send(channel, payload);
  }
  function setStatus(next: AiStatus) {
    status = next;
    // A healthy connection gets a fresh retry even if no turn has been sent yet.
    if (next.state === 'ready' || next.state === 'signin') mayRestart = true;
    publish(CHANNELS.aiStatus, next);
  }
  function emit(event: AiEvent) {
    publish(CHANNELS.aiEvent, event);
  }
  function deliver(turn: Turn, event: AiEvent) {
    if (active !== turn) return;
    if (event.kind === 'done') {
      active = undefined;
      tools.cancel();
    }
    emit(event);
  }
  function fail(turn: Turn, error: unknown) {
    deliver(turn, { id: turn.id, kind: 'done', status: 'failed', error: detail(error) });
  }

  function notification(method: string, params: Fields) {
    const turn = active;
    if (!turn || !threadId || params.threadId !== threadId) return;
    const id = typeof params.turnId === 'string' ? params.turnId : nestedId(params.turn);
    if (!id) return;
    const event = toAiEvent(turn.id, method, params);
    if (!event) return;
    // stdout can deliver the start reply and several notifications before the await resumes.
    if (!turn.turnId) turn.early.push({ turnId: id, event });
    else if (turn.turnId === id) deliver(turn, event);
  }

  async function serverRequest(method: string, params: Fields) {
    if (method !== 'item/tool/call') return answerOtherRequest(method);
    const turn = active;
    if (turn && !turn.turnId) await turn.starting;
    const name = params.tool;
    const valid =
      turn &&
      turn === active &&
      turn.turnId &&
      turn.turnId === params.turnId &&
      params.threadId === threadId &&
      params.namespace == null &&
      typeof name === 'string';
    const result = valid
      ? await tools.run(name, params.arguments)
      : { ok: false, text: 'This tool call does not belong to the active music request.' };
    if (valid && active === turn) {
      emit({ id: turn.id, kind: 'tool', name, ok: result.ok, summary: result.text.slice(0, 240) });
    }
    return { success: result.ok, contentItems: [{ type: 'inputText', text: result.text }] };
  }

  function disconnected(server: Rpc, error: Error) {
    if (rpc !== server) return;
    rpc = undefined;
    if (disposed) return;
    if (active) fail(active, error);
    tools.cancel();
    setStatus({ state: 'error', detail: detail(error) });
    if (mayRestart) {
      mayRestart = false;
      restart = setTimeout(() => {
        void connect();
      }, 250);
    }
  }

  async function boot() {
    setStatus({ state: 'starting' });
    if (!rpc) {
      cwd = await libraryPath(context.paths);
      if (disposed) return;
      const server: Rpc = new Rpc(spawnServer(cwd), notification, serverRequest, (error) =>
        disconnected(server, error),
      );
      rpc = server;
      await server.request('initialize', {
        clientInfo: { name: 'music_workstation', title: 'Music Workstation', version: '0.0.0' },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      server.notify('initialized');
    }
    const server = rpc;
    const account = await server.request('account/read', { refreshToken: false });
    if (!account.account && account.requiresOpenaiAuth !== false) {
      setStatus({ state: 'signin', detail: 'Run codex login in Terminal, then check again.' });
      return;
    }
    // The model in the person's own Codex settings may not be offered to this account: ask what is.
    try {
      const listed = await server.request('model/list', {});
      const data = Array.isArray(listed.data) ? (listed.data as Fields[]) : [];
      models = data
        .filter((entry) => typeof entry.id === 'string' && entry.hidden !== true)
        .map((entry) => ({
          id: entry.id as string,
          name: typeof entry.displayName === 'string' ? entry.displayName : (entry.id as string),
        }));
      if (!model || !models.some((entry) => entry.id === model))
        model =
          (data.find((entry) => entry.isDefault === true)?.id as string | undefined) ??
          models[0]?.id;
    } catch {
      models = [];
    }
    const common = {
      ...(model ? { model } : {}),
      cwd,
      runtimeWorkspaceRoots: [cwd],
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
      config: {
        web_search: 'disabled',
        sandbox_workspace_write: {
          writable_roots: [],
          network_access: false,
          exclude_tmpdir_env_var: true,
          exclude_slash_tmp: true,
        },
      },
      developerInstructions: await instructions(context.paths.repo),
    };
    let response: Fields | undefined;
    if (threadId) {
      try {
        response = await server.request('thread/resume', {
          ...common,
          threadId,
          excludeTurns: true,
        });
      } catch (error) {
        // A newly started thread has no saved conversation until its first turn.
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === -32600 &&
            error.message === `no rollout found for thread id ${threadId}`
          )
        )
          throw error;
      }
    }
    const lostHistory = Boolean(threadId && !response);
    response ??= await server.request('thread/start', {
      ...common,
      environments: localEnvironment(cwd),
      dynamicTools: TOOLS.map(({ name, description, input }) => ({
        type: 'function',
        name,
        description,
        inputSchema: input,
      })),
    });
    if (!hasLibraryPolicy(response, cwd)) {
      throw new Error(
        'Codex could not apply the offline library workspace. Check the local Codex configuration.',
      );
    }
    threadId = nestedId(response.thread);
    if (!threadId) throw new Error('Codex did not return a thread ID.');
    setStatus({
      state: 'ready',
      ...(lostHistory && {
        detail: 'The previous conversation was unavailable. A new one is ready.',
      }),
      model: typeof response.model === 'string' ? response.model : model,
      models,
    });
  }

  function connect(): Promise<void> {
    if (disposed || status.state === 'ready') return Promise.resolve();
    if (!connecting) {
      clearTimeout(restart);
      connecting = boot()
        .catch((error: unknown) => {
          if (disposed) return;
          rpc?.close(error instanceof Error ? error : new Error(detail(error)));
          setStatus({ state: 'error', detail: detail(error) });
        })
        .finally(() => {
          connecting = undefined;
        });
    }
    return connecting;
  }

  async function start(turn: Turn, request: SendRequest): Promise<DispatchStatus> {
    let submitted = false;
    try {
      await connect();
      if (active !== turn) return 'not-sent';
      if (!rpc || !threadId || status.state !== 'ready')
        throw new Error(status.detail ?? 'Codex is unavailable.');
      submitted = true;
      const response = await rpc.request('turn/start', {
        threadId,
        environments: localEnvironment(cwd),
        input: [request.context, request.text].filter(Boolean).map(inputText),
        cwd,
        runtimeWorkspaceRoots: [cwd],
        approvalPolicy: 'never',
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: [cwd],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        },
      });
      const startedId = nestedId(response.turn);
      if (!startedId) throw new Error('Codex did not return a turn ID.');
      if (active !== turn) return 'accepted';
      turn.turnId = startedId;
      for (const { turnId, event } of turn.early) {
        if (turnId === turn.turnId) deliver(turn, event);
      }
      turn.early.length = 0;
      return 'accepted';
    } catch (error) {
      fail(turn, error);
      return submitted ? 'unknown' : 'not-sent';
    }
  }

  function send(request: SendRequest) {
    if (active?.id === request.id) return;
    emit({ id: request.id, kind: 'started' });
    if (active) {
      emit({
        id: request.id,
        kind: 'done',
        status: 'failed',
        error: 'A request is already running.',
      });
      return;
    }
    mayRestart = true;
    const turn: Turn = { id: request.id, early: [] };
    active = turn;
    turn.starting = start(turn, request);
    return turn.starting;
  }

  async function control(id: string, text?: string): Promise<DispatchStatus> {
    const turn = active;
    if (!turn || turn.id !== id) return 'not-sent';
    await turn.starting;
    if (active !== turn || !turn.turnId || !rpc) return 'not-sent';
    try {
      if (text === undefined) {
        await rpc.request('turn/interrupt', { threadId, turnId: turn.turnId });
        return 'accepted';
      }
      const reply = await rpc.request('turn/steer', {
        threadId,
        expectedTurnId: turn.turnId,
        input: [inputText(text)],
      });
      return reply.turnId === turn.turnId ? 'accepted' : 'unknown';
    } catch (error) {
      if (active === turn) emit({ id, kind: 'activity', text: detail(error) });
      // The request may have been applied before its reply was lost.
      return 'unknown';
    }
  }

  context.ipcMain.handle(CHANNELS.ai, async (event, method, ...args) => {
    const page = context.window()?.webContents;
    if (!page || event.sender !== page || event.senderFrame !== page.mainFrame) {
      throw new Error('Only the project window can use the music assistant.');
    }
    switch (method) {
      case 'status':
        if (status.state === 'signin' || status.state === 'starting') await connect();
        return status;
      case 'send':
        void send(args[0]);
        return;
      case 'sendVoice': {
        const request = fields(args[0]);
        if (
          !request ||
          typeof request.id !== 'string' ||
          !request.id ||
          typeof request.text !== 'string' ||
          !request.text.trim() ||
          typeof request.context !== 'string'
        )
          throw new Error('Expected a request ID, context and a spoken instruction.');
        if (active) return active.id === request.id ? 'unknown' : 'not-sent';
        return send({ id: request.id, text: request.text, context: request.context });
      }
      case 'steer':
        await control(args[0], args[1]);
        return;
      case 'steerVoice':
        if (typeof args[0] !== 'string' || typeof args[1] !== 'string' || !args[1].trim())
          throw new Error('Expected a turn ID and a spoken instruction.');
        return control(args[0], args[1]);
      case 'stop':
        await control(args[0]);
        return;
      case 'setModel':
        if (typeof args[0] !== 'string' || active) return status;
        model = args[0];
        threadId = undefined;
        setStatus({ state: 'starting', models });
        await connect();
        return status;
      default:
        throw new Error('Unknown music assistant method.');
    }
  });
  void connect();
  const close = () => {
    disposed = true;
    clearTimeout(restart);
    process.off('exit', close);
    context.ipcMain.removeHandler(CHANNELS.ai);
    tools.dispose();
    rpc?.close();
  };
  process.once('exit', close);
  return close;
}
