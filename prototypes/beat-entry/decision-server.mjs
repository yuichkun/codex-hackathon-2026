// Server-only. The private Site Worker and local Vite middleware share this route.
export const DECISION_PATH = '/api/groove-decision';
const endpoint = 'https://api.openai.com/v1/decisions';
const voices = new Set([36, 38, 39, 45, 50, 42, 46, 51]);
const choices = {
  rhythm: {
    space: 'Leave space between supporting hits while preserving the pulse.',
    pocket: 'A grounded pulse with consistent backbeats.',
    swing: 'Late swung offbeats within a repeating jazz ride phrase.',
    broken: 'A recurring syncopated kick or backbeat figure.'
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
    + 'MIDI voices: 36 kick, 38 clap, 39 percussion, 45 808 bass, 50 synth, 42 closed hi-hat, 46 shaker, 51 ride. '
    + 'The vertical axis (direction.tension) sets style. At 0 play chill jazz with a swung ride pulse '
    + 'and quiet comping. At 1 play aggressive metal with a straight subdivision, strong backbeat and kick figures. '
    + 'The horizontal axis (direction.density) sets only how many strokes to play, from sparse at 0 to dense at 1. '
    + 'Sparse metal keeps its hard accents; dense jazz keeps its swing and light touch. '
    + 'Choose a profile within those settings, keeping the entered accents and a repeatable bar-long pulse.',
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

// Only fixed failure stages, HTTP status and these provider codes may reach the private log.
const diagnosticCodes = new Set([
  'invalid_api_key', 'incorrect_api_key', 'insufficient_permissions', 'permission_denied',
  'model_not_found', 'model_not_available', 'insufficient_quota', 'rate_limit', 'rate_limit_exceeded',
  'invalid_request_error', 'invalid_value', 'missing_required_parameter', 'unsupported_value',
  'authentication_error', 'permission_error', 'not_found_error', 'rate_limit_error', 'server_error', 'api_error',
  'unsupported_country_region_territory', 'billing_not_active', 'organization_verification_required',
  'access_terminated', 'missing_scope'
]);

function reportFailure(stage, status, code) {
  const record = {stage};
  if (Number.isInteger(status) && status >= 100 && status <= 599) record.status = status;
  if (diagnosticCodes.has(code)) record.code = code;
  console.warn(JSON.stringify(record));
  return null;
}

async function choose(input, apiKey, fetchImpl) {
  const signal = AbortSignal.timeout(6000);
  let upstream, data;
  try {
    upstream = await fetchImpl(endpoint, {
      // Workers supports manual redirects across compatibility dates. The non-2xx path rejects them.
      method: 'POST', redirect: 'manual', signal,
      headers: {'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json'},
      body: JSON.stringify({
        model: 'gpt-6-luna',
        input: [{role: 'user', content: [{type: 'input_json', data: input}]}],
        questions
      })
    });
    if (!upstream.ok) {
      const error = (await readSmallBody(upstream))?.error;
      const code = diagnosticCodes.has(error?.code) ? error.code : error?.type;
      return reportFailure('decisions_http', upstream.status, code);
    }
    data = await upstream.json();
  } catch (error) {
    if (upstream && !upstream.ok) return reportFailure('decisions_http', upstream.status);
    if (signal.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      reportFailure('decisions_timeout', upstream?.status);
      throw new DOMException('', 'TimeoutError');
    }
    if (upstream && (error instanceof SyntaxError || error instanceof RangeError)) {
      return reportFailure('decisions_json', upstream.status);
    }
    return reportFailure('decisions_network', upstream?.status);
  }
  const answers = data?.answers;
  if (!Array.isArray(answers)) return reportFailure('decisions_invalid_answer', upstream.status);
  const plan = {};
  for (const name of Object.keys(choices)) {
    const results = answers.filter(answer => answer?.name === name);
    if (results.length !== 1 || results[0].type !== 'choice' ||
        typeof results[0].choice !== 'string' || !Object.hasOwn(choices[name], results[0].choice)) {
      const refused = answers.some(answer => answer?.type === 'refusal');
      return reportFailure(refused ? 'decisions_refused' : 'decisions_invalid_answer', upstream.status);
    }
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
