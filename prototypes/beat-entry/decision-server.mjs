// Server-only. The private Site Worker and local Vite middleware share this route.
export const DECISION_PATH = '/api/groove-decision';
const endpoint = 'https://api.openai.com/v1/decisions';
const voices = new Set([36, 38, 39, 45, 50, 42, 46, 51]);
const choices = {
  rhythm: {
    space: 'Sparse onsets with generous rests.',
    pocket: 'A steady pulse supporting strong backbeats.',
    swing: 'An uneven subdivision with a loping, delayed feel.',
    broken: 'Syncopation, interruptions and displaced accents.'
  },
  touch: {
    brush: 'Light, soft articulation.',
    natural: 'Balanced dynamics with human accents.',
    drive: 'Firm attacks and pushing energy.',
    doubleKick: 'Rapid kick-drum figures in an energetic, kick-led pattern.'
  }
};
const questions = Object.entries(choices).map(([name, options]) => ({
  name, type: 'choice',
  instructions: 'Choose the ' + name + ' profile for this one-bar drum sketch. '
    + 'Steps 0 through 15.5 use sixteenth-note units; half steps are intentional thirty-second notes. '
    + 'MIDI voices: 36 kick, 38 snare, 39 clap, 45 low tom, 50 high tom, 42 closed hi-hat, 46 open hi-hat, 51 ride. '
    + 'Horizontal pad x is density: at 0 keep it sparse and chill, at 0.5 stay closest to the entered rhythm, '
    + 'and at 1 use jazz-style swung or displaced comping. Vertical pad y is tension: at 0 use quiet acoustic '
    + 'articulation, and at 1 use aggressive metal articulation and double kick. Interpolate between anchors.',
  choices: Object.entries(options).map(([value, description]) => ({value, description}))
}));

function response(status, data) {
  return Response.json(data, {status, headers: {'Cache-Control': 'no-store'}});
}

function canonicalInput(value) {
  if (!value || !Array.isArray(value.events) || !value.events.length || value.events.length > voices.size * 32) return null;
  const {density, tension} = value.direction ?? {};
  if (![density, tension].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return null;
  const cells = new Map();
  for (const event of value.events) {
    if (!event || typeof event.step !== 'number' || !Number.isInteger(event.step * 2) || event.step < 0 || event.step >= 16
        || !voices.has(event.note)) return null;
    cells.set(event.step * 128 + event.note, {step: event.step, note: event.note});
  }
  const events = [...cells.values()].sort((a, b) => a.step - b.step || a.note - b.note);
  return {events, direction: {density: Math.round(density * 100) / 100, tension: Math.round(tension * 100) / 100}};
}

async function readSmallBody(request) {
  const maxBytes = 10240;
  if (Number(request.headers.get('content-length')) > maxBytes) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const buffer = new Uint8Array(maxBytes);
  let length = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    if (length + value.length > maxBytes) {
      await reader.cancel();
      throw new RangeError();
    }
    buffer.set(value, length);
    length += value.length;
  }
  return JSON.parse(new TextDecoder().decode(buffer.subarray(0, length)));
}

async function choose(input, apiKey, fetchImpl) {
  const upstream = await fetchImpl(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
    headers: {'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json'},
    body: JSON.stringify({
      model: 'gpt-6-luna',
      input: [{role: 'user', content: [{type: 'input_json', data: input}]}],
      questions
    })
  });
  if (!upstream.ok) return null;
  const {answers} = await upstream.json();
  if (!Array.isArray(answers)) return null;
  const plan = {};
  for (const name of Object.keys(choices)) {
    const results = answers.filter(answer => answer?.name === name);
    if (results.length !== 1 || results[0].type !== 'choice' ||
        typeof results[0].choice !== 'string' || !Object.hasOwn(choices[name], results[0].choice)) return null;
    plan[name] = results[0].choice;
  }
  return plan;
}

export function createGrooveDecisionHandler(fetchImpl = fetch) {
  const cache = new Map();
  const pending = new Map();
  return async function handle(request, {apiKey} = {}) {
    if (request.method !== 'POST') return response(405, {error: 'post_required'});
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return response(403, {error: 'origin_denied'});
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return response(415, {error: 'json_required'});
    let input;
    try {
      input = canonicalInput(await readSmallBody(request));
    } catch (error) {
      return response(error instanceof RangeError ? 413 : 400, {error: 'invalid_input'});
    }
    if (!input) return response(400, {error: 'invalid_input'});
    if (!apiKey) return response(503, {error: 'decisions_unconfigured'});

    const key = JSON.stringify(input);
    const cached = cache.get(key);
    if (cached && cached.until > Date.now()) return response(200, cached.plan);
    cache.delete(key);
    let work = pending.get(key);
    if (!work) {
      if (pending.size >= 8) return response(429, {error: 'decisions_busy'});
      work = choose(input, apiKey, fetchImpl).then(plan => {
        if (plan) {
          if (cache.size >= 128) cache.delete(cache.keys().next().value);
          cache.set(key, {plan, until: Date.now() + 300000});
        }
        return plan;
      }).finally(() => pending.delete(key));
      pending.set(key, work);
    }
    try {
      const plan = await work;
      return plan ? response(200, plan) : response(502, {error: 'decisions_unavailable'});
    } catch (error) {
      const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      return response(timeout ? 504 : 502, {error: 'decisions_unavailable'});
    }
  };
}

export const handleGrooveDecision = createGrooveDecisionHandler();
