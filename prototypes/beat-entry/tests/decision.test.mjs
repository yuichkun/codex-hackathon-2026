import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {DECISION_PATH, createGrooveDecisionHandler} from '../decision-server.mjs';

const direction = {density: 0.5, tension: 0.6};
const events = [{step: 4, note: 38}, {step: 0, note: 36}];
const plan = {rhythm: 'swing', touch: 'natural'};
const answers = [
  {type: 'choice', name: 'touch', choice: 'natural'},
  {type: 'choice', name: 'rhythm', choice: 'swing'}
];
function request(input = {events, direction}, options = {}) {
  return new Request('http://localhost' + DECISION_PATH, {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(input), ...options
  });
}

test('real Decisions contract only forwards canonical onsets and pad, coalesces and caches valid named choices', async () => {
  let calls = 0;
  const handle = createGrooveDecisionHandler(async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/decisions');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers.Authorization, 'Bearer unit-test-only');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'gpt-6-luna');
    assert.deepEqual(body.input, [{role: 'user', content: [{type: 'input_json', data: {
      events: [events[1], events[0]], direction
    }}]}]);
    assert.deepEqual(body.questions.map(q => [q.type, q.name, q.choices.map(c => c.value)]), [
      ['choice', 'rhythm', ['space', 'pocket', 'swing', 'broken']],
      ['choice', 'touch', ['brush', 'natural', 'drive', 'doubleKick']]
    ]);
    await new Promise(resolve => setTimeout(resolve, 10));
    return Response.json({answers});
  });
  const input = {events: [...events, {...events[0], velocity: 75, offset: 0.02}],
    direction: {...direction, tension: 0.601}, privateLibrary: 'excluded'};
  const options = {apiKey: 'unit-test-only'};
  const results = await Promise.all([handle(request(input), options), handle(request(), options)]);
  for (const res of results) {
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), plan);
  }
  assert.deepEqual(await (await handle(request(), options)).json(), plan);
  assert.equal(calls, 1);
  assert.equal((await handle(request())).status, 503);
});

test('rejects empty, oversized, invalid and cross-origin requests before contacting upstream', async () => {
  let calls = 0;
  const handle = createGrooveDecisionHandler(() => { calls++; });
  const inputs = [
    [request({events: [], direction}), 400],
    [request({events: [{step: 16, note: 38}], direction}), 400],
    [request({events: [{step: 0.25, note: 38}], direction}), 400],
    [request({events: [{step: '0.5', note: 38}], direction}), 400],
    [request({events: [{step: Infinity, note: 38}], direction}), 400],
    [request({events: [{step: 0, note: 37}], direction}), 400],
    [request({events, direction: {density: 0.5, tension: Infinity}}), 400],
    [request({events, direction: {density: -1, tension: 0.5}}), 400],
    [request({events, direction, padding: 'x'.repeat(11000)}), 413],
    [request({}, {headers: {'Content-Type': 'text/plain'}}), 415],
    [request({}, {headers: {'Content-Type': 'application/json', Origin: 'https://other.example'}}), 403],
    [new Request('http://localhost' + DECISION_PATH), 405],
  ];
  for (const [req, code] of inputs) assert.equal((await handle(req, {apiKey: 'unit-test-only'})).status, code);
  assert.equal(calls, 0);
});

test('accepts the full eight-voice 256-cell grid and keeps odd thirty-seconds distinct in the decision cache', async () => {
  const received = [];
  const handle = createGrooveDecisionHandler(async (url, {body}) => {
    const {input, questions} = JSON.parse(body);
    received.push(input[0].content[0].data.events);
    for (const {instructions} of questions) {
      assert.match(instructions, /direction\.tension\) sets style\. At 0 play chill jazz/);
      assert.match(instructions, /At 1 play aggressive metal with a straight subdivision/);
      assert.match(instructions, /direction\.density\) sets only how many strokes to play, from sparse at 0 to dense at 1/);
    }
    return Response.json({answers});
  });
  const grid = Array.from({length: 32}, (_, i) => [36, 38, 39, 42, 45, 46, 50, 51].map(note => ({step: i / 2, note}))).flat();
  for (const events of [[{step: 0, note: 36}], [{step: 0.5, note: 36}], grid]) {
    assert.equal((await handle(request({events, direction}), {apiKey: 'unit-test-only'})).status, 200);
  }
  assert.equal(received.length, 3);
  assert.deepEqual(received[2], grid);
  assert.equal((await handle(request({events: [...grid, grid[0]], direction}), {apiKey: 'unit-test-only'})).status, 400);
});

test('refusals, ambiguous or invalid choices, timeouts and upstream credential failures never become a plan', async () => {
  for (const data of [
    {answers: [{name: 'rhythm', type: 'refusal'}, answers[0]]},
    {answers: [...answers, answers[0]]},
    {answers: [answers[0], {...answers[1], choice: 'unlisted'}]},
  ]) {
    const handle = createGrooveDecisionHandler(async () => Response.json(data));
    assert.equal((await handle(request(), {apiKey: 'unit-test-only'})).status, 502);
  }
  const error = createGrooveDecisionHandler(async () => new Response('private provider error', {status: 401}));
  assert.deepEqual(await (await error(request(), {apiKey: 'unit-test-only'})).json(), {error: 'decisions_unavailable'});
  const timeout = createGrooveDecisionHandler(() => {throw new DOMException('', 'TimeoutError');});
  assert.equal((await timeout(request(), {apiKey: 'unit-test-only'})).status, 504);
});

test('client debounces, drops stale delivery, reuses a current plan and never uploads raw performances', async () => {
  const source = await readFile(new URL('../decision-client.js', import.meta.url), 'utf8');
  let start, pending;
  const requests = [], results = [];
  const window = {};
  vm.runInNewContext(await readFile(new URL('../kit.js', import.meta.url), 'utf8'), {window});
  vm.runInNewContext(source, {window, AbortController, queueMicrotask, clearTimeout,
    setTimeout(fn, ms) {
      return setTimeout(fn, ms === 280 ? 5 : ms);
    },
    async fetch(url, init) {
      requests.push({url, init});
      start();
      return new Promise(resolve => {pending = resolve;});
    }
  });
  const recommend = window.beatDecisions.recommend;
  const send = (events, direction) => recommend(events, direction, result => results.push({...result}));
  const started = () => new Promise(resolve => {start = resolve;});
  const first = started();
  send(events, direction)();
  send(events, direction);
  await first;
  const prior = pending;
  const second = started();
  send([{step: 7, note: 42, velocity: 99, offset: 0.15, source: 'private'},
    {step: 7, note: 51, offset: 0.5, velocity: 80}], direction);
  await second;
  assert.equal(requests.length, 2);
  assert.equal(requests[0].init.signal.aborted, true);
  assert.equal(requests[1].url, DECISION_PATH);
  assert.deepEqual(JSON.parse(requests[1].init.body), {events: [{step: 7, note: 42}, {step: 7.5, note: 51}], direction});
  prior(Response.json({rhythm: 'broken', touch: 'drive'}));
  pending(Response.json(plan));
  await new Promise(resolve => setTimeout(resolve, 10));
  send([{step: 7.5, note: 51}, {step: 7, note: 42}], direction);
  await new Promise(resolve => queueMicrotask(resolve));
  assert.deepEqual(results, [plan, plan]);
  assert.equal(requests.length, 2);
});
