import { Readable } from 'node:stream';
import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';
import { DECISION_PATH, handleGrooveDecision } from './decision-server.mjs';
import { serveLocalKit } from './local-kit-server.mjs';

function decisionsMiddleware(server, apiKey) {
  server.middlewares.use(async (req, res, next) => {
    if (req.url?.split('?')[0] !== DECISION_PATH) return next();
    try {
      const url = new URL(DECISION_PATH, 'http://' + req.headers.host);
      const options = {method: req.method, headers: req.headers};
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        options.body = Readable.toWeb(req);
        options.duplex = 'half';
      }
      const result = await handleGrooveDecision(new Request(url, options), {apiKey});
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(await result.text());
    } catch (error) {
      next(error);
    }
  });
}

export default defineConfig(({mode}) => {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const apiKey = process.env.OPENAI_API_KEY || loadEnv(mode, root, 'OPENAI_').OPENAI_API_KEY;
  const install = server => decisionsMiddleware(server, apiKey);
  return {plugins: [
    {name: 'groove-decisions', configureServer: install, configurePreviewServer: install},
    {name: 'private-local-kit', configureServer(server) { server.middlewares.use(serveLocalKit); }}
  ]};
});
