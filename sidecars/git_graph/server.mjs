import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { InputError } from './lib/git.mjs';
import { createHandlers } from './lib/handlers.mjs';

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

const FONT_SETTINGS = join(homedir(), '.gemini', 'antigravity', 'sidecar_data',
  'agy-powertools', 'inspector', 'settings.json');
const BODY_LIMIT = 1024 * 1024;

function powertoolsFontCss() {
  try {
    const settings = JSON.parse(readFileSync(FONT_SETTINGS, 'utf8'));
    const font = typeof settings.fontFamily === 'string' ? settings.fontFamily.replace(/["\\]/g, '').trim() : '';
    const weight = Number(settings.fontWeight);
    const rules = [];
    if (font && font.length <= 128 && !/[;{}<>\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(font)) {
      rules.push('--ui-font: "' + font + '", var(--ui-font-default);');
    }
    if (Number.isInteger(weight) && weight >= 1 && weight <= 1000) {
      rules.push('--ui-font-weight: ' + weight + ';');
    }
    return rules.length ? ':root { ' + rules.join(' ') + ' }' : '';
  } catch {
    return '';
  }
}

function renderHtml() {
  return readFileSync(new URL('./index.html', import.meta.url), 'utf8')
    .replace('/*__POWERTOOLS_FONT_CSS__*/', () => powertoolsFontCss());
}

function sendJson(response, code, data) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        chunks.length = 0;
        reject(new InputError('JSON body exceeds 1 MB.'));
      } else {
        chunks.push(chunk);
      }
    });
    request.on('error', reject);
    request.on('end', () => {
      if (size > BODY_LIMIT) return;
      try {
        const data = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
        resolve(data);
      } catch {
        reject(new InputError('Expected a JSON object.'));
      }
    });
  });
}

function runStandalone(handlers) {
  const portOption = process.argv.indexOf('--port');
  const portValue = portOption === -1 ? '0' : process.argv[portOption + 1] || '';
  const port = Number(portValue);
  if (!/^\d+$/.test(portValue) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Use --port with a port number from 0 to 65535.');
  }

  const server = createServer(async (request, response) => {
    try {
      const expectedHost = '127.0.0.1:' + server.address().port;
      if (request.headers.host !== expectedHost ||
          (request.headers.origin && request.headers.origin !== 'http://' + expectedHost)) {
        throw new InputError('Expected a local request.');
      }
      const route = new URL(request.url, 'http://' + expectedHost).pathname;
      if (request.method === 'GET' && route === '/') {
        const html = renderHtml();
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
        });
        response.end(html);
      } else if (route.startsWith('/api/') && request.method === 'POST' && Object.hasOwn(handlers, route)) {
        const type = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (type !== 'application/json') throw new InputError('Use Content-Type: application/json.');
        if (Number(request.headers['content-length']) > BODY_LIMIT) {
          request.resume();
          throw new InputError('JSON body exceeds 1 MB.');
        }
        const data = await readJson(request);
        sendJson(response, 200, await handlers[route](data));
      } else {
        sendJson(response, 400, { ok: false, error: 'Unknown route or HTTP method.' });
      }
    } catch (error) {
      sendJson(response, error instanceof InputError ? 400 : 500, { ok: false, error: error.message });
    }
  });

  const shutdown = () => server.close();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write('READY http://127.0.0.1:' + server.address().port + '\n');
  });
}

const handlers = createHandlers();
if (process.argv.includes('--standalone')) {
  runStandalone(handlers);
} else {
  const { SidecarApp } = await import('sidecar_sdk');
  const app = new SidecarApp();
  app.page('/', () => renderHtml());
  for (const [route, handler] of Object.entries(handlers)) app.api(route, handler);
  app.run();
}
