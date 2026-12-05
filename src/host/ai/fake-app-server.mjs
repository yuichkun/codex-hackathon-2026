// A local stdio peer for the bridge integration tests. No model or network is involved.
// Its wire log lets the tests inspect exactly what crossed the process boundary.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const write = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const respond = (id, result) => write({ id, result });
const notify = (method, params) => write({ method, params });
const signedOut = process.argv.includes('--signed-out');
let threadId;
let turnId;
let threads = 0;
let turns = 0;

function turn(status) {
  return { id: turnId, status, items: [], itemsView: 'full', error: null };
}

function complete(status) {
  notify('turn/completed', { threadId, turn: turn(status) });
}

function message(text) {
  const itemId = 'message-' + turnId;
  notify('item/agentMessage/delta', { threadId, turnId, itemId, delta: text });
  notify('item/completed', {
    threadId,
    turnId,
    item: { type: 'agentMessage', id: itemId, text, phase: 'final_answer' },
    completedAtMs: Date.now(),
  });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, error } = JSON.parse(line);
  appendFileSync('wire.jsonl', line + '\n');
  if (method === 'initialize') {
    respond(id, {
      userAgent: 'test',
      codexHome: process.cwd(),
      platformFamily: 'unix',
      platformOs: 'linux',
    });
  } else if (method === 'account/read') {
    respond(id, {
      account: signedOut ? null : { type: 'apiKey' },
      requiresOpenaiAuth: true,
      userId: null,
      workspaceRouting: null,
    });
  } else if (method === 'thread/resume' && process.argv.includes('--missing-rollout')) {
    threads = 1;
    write({
      id,
      error: { code: -32600, message: 'no rollout found for thread id ' + params.threadId },
    });
  } else if (method === 'thread/start' || method === 'thread/resume') {
    threadId = method === 'thread/start' ? 'thread-' + ++threads : params.threadId;
    respond(id, {
      thread: {
        id: threadId,
        environments: [
          { environmentId: 'local', cwd: process.cwd(), runtimeWorkspaceRoots: [process.cwd()] },
        ],
      },
      model: 'test-model',
      cwd: process.cwd(),
      runtimeWorkspaceRoots: [process.cwd()],
      approvalPolicy: 'never',
      sandbox: {
        type: 'workspaceWrite',
        writableRoots: [process.cwd()],
        networkAccess: process.argv.includes('--different-policy'),
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    });
  } else if (method === 'turn/start') {
    turnId = 'turn-' + ++turns;
    respond(id, { turn: turn('inProgress') });
    notify('turn/started', { threadId, turn: turn('inProgress') });
    const words = params.input.map((part) => part.text ?? '').join(' ');
    if (words.includes('Inspect the piece')) {
      notify('error', { threadId, turnId, willRetry: true, error: { message: 'Retrying turn.' } });
      write({
        method: 'item/commandExecution/requestApproval',
        id: 'approval',
        params: {
          kind: 'command',
          threadId,
          turnId,
          itemId: 'command-1',
          cwd: process.cwd(),
          command: 'example',
          startedAtMs: Date.now(),
        },
      });
    } else if (words.includes('Wait for my cue')) {
      message('Waiting.');
    } else if (words.includes('Simulate a crash')) {
      process.exit(19);
    } else {
      message('Another turn.');
      complete('completed');
    }
  } else if (id === 'approval') {
    write({
      id: 'tool',
      method: 'item/tool/call',
      params: {
        threadId,
        turnId,
        callId: 'call-1',
        namespace: null,
        tool: 'get_project',
        arguments: {},
      },
    });
  } else if (id === 'tool') {
    message(result?.contentItems?.[0]?.text ?? error?.message ?? 'Missing tool result.');
    complete('completed');
  } else if (method === 'turn/steer') {
    respond(id, { turnId });
    message(params.input[0].text);
  } else if (method === 'turn/interrupt') {
    respond(id, {});
    complete('interrupted');
  } else if (id !== undefined && method) {
    write({ id, error: { code: -32601, message: 'Unknown method: ' + method } });
  }
}
