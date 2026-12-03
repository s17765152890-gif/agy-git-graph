import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandlers } from '../sidecars/git_graph/lib/handlers.mjs';
import { renderIndexHtml } from '../sidecars/git_graph/lib/render.mjs';
import { discoverWorkspaces } from '../sidecars/git_graph/lib/workspaces.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const APP_URI = 'ui://git-graph/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error) => {
    if (error?.code !== 'EPIPE') throw error;
  });
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {
    // Fallback below.
  }
  return '1.1.0';
}

const SERVER_VERSION = readPackageVersion();
const handlers = createHandlers();

const TOOLS = [
  {
    name: 'open_git_graph',
    title: 'Git Graph',
    description:
      'Open the Git Graph view to inspect working-tree changes, stage/commit files, view diffs, and browse the multi-branch SVG commit graph.',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: {
          type: 'string',
          description: 'Optional local Git repository path to open.',
        },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'global', title: 'Git Graph' }],
      },
    },
  },
  {
    name: 'git_graph_rpc',
    title: 'Git Graph App RPC',
    description: 'App-only RPC bridge for Git Graph UI.',
    inputSchema: {
      type: 'object',
      properties: {
        route: { type: 'string' },
        payload: { type: 'object' },
      },
      required: ['route'],
      additionalProperties: false,
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
];

const RESOURCES = [
  {
    uri: APP_URI,
    name: 'Git Graph',
    description: 'Interactive Git working-tree changes, diffs, and multi-branch SVG commit graph.',
    mimeType: APP_MIME,
    _meta: {
      ui: { prefersBorder: false },
    },
  },
];

function sendMessage(msg) {
  try {
    process.stdout.write(JSON.stringify(msg) + '\n');
  } catch {
    // Ignore closed stdout during shutdown.
  }
}

function sendResult(id, result) {
  if (id === undefined || id === null) return;
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  if (id === undefined || id === null) return;
  sendMessage({ jsonrpc: '2.0', id, error: { code, message: String(message || 'Internal error') } });
}

function readAppHtml() {
  const bridgePath = join(__dirname, 'ext-apps-bridge.js');
  const mcpBridgeScript = readFileSync(bridgePath, 'utf8');
  return renderIndexHtml({ mcpBridgeScript });
}

async function handleToolCall(params = {}) {
  const name = params?.name;
  const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};

  if (name === 'open_git_graph') {
    const { repos } = await discoverWorkspaces();
    const initialRepoPath = typeof args.repoPath === 'string' ? args.repoPath.trim() : '';
    const structuredContent = { ok: true, initialRepoPath, repos };
    return {
      content: [{ type: 'text', text: 'Opened Git Graph.' }],
      structuredContent,
    };
  }

  if (name === 'git_graph_rpc') {
    const route = typeof args.route === 'string' ? args.route.trim().replace(/^\/+/, '') : '';
    const apiRoute = '/api/' + route;
    if (!route || !Object.hasOwn(handlers, apiRoute)) {
      const msg = `Unknown Git Graph RPC route: ${route}`;
      return {
        isError: true,
        content: [{ type: 'text', text: msg }],
        structuredContent: { ok: false, error: msg },
      };
    }
    try {
      const payload = args.payload && typeof args.payload === 'object' ? args.payload : {};
      const result = await handlers[apiRoute](payload);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      const msg = error?.message || String(error);
      return {
        isError: true,
        content: [{ type: 'text', text: msg }],
        structuredContent: { ok: false, error: msg },
      };
    }
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
}

async function dispatch(msg) {
  if (!msg || typeof msg !== 'object') {
    sendError(null, -32600, 'Invalid Request');
    return;
  }
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (typeof method !== 'string') {
    if (!isNotification) sendError(id, -32600, 'Invalid Request');
    return;
  }

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    switch (method) {
      case 'initialize': {
        const protocolVersion = typeof params?.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : '2025-03-26';
        sendResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: 'agy-git-graph_git_graph',
            version: SERVER_VERSION,
          },
        });
        return;
      }
      case 'ping':
        sendResult(id, {});
        return;
      case 'tools/list':
        sendResult(id, { tools: TOOLS });
        return;
      case 'tools/call':
        sendResult(id, await handleToolCall(params));
        return;
      case 'resources/list':
        sendResult(id, { resources: RESOURCES });
        return;
      case 'resources/templates/list':
        sendResult(id, { resourceTemplates: [] });
        return;
      case 'resources/read': {
        if (params?.uri !== APP_URI) {
          sendError(id, -32602, `Resource not found: ${params?.uri || ''}`);
          return;
        }
        sendResult(id, {
          contents: [
            {
              uri: APP_URI,
              mimeType: APP_MIME,
              text: readAppHtml(),
            },
          ],
        });
        return;
      }
      default:
        if (!isNotification) sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (error) {
    if (!isNotification) sendError(id, -32603, error?.message || 'Internal error');
  }
}

export function startStdioServer() {
  const inFlight = new Set();
  let closing = false;

  const track = (parsed) => {
    if (closing) return;
    const task = dispatch(parsed).catch((error) => {
      sendError(parsed?.id, -32603, error?.message || 'Internal error');
    });
    inFlight.add(task);
    task.finally(() => inFlight.delete(task));
  };

  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        track(JSON.parse(line));
      } catch {
        sendError(null, -32700, 'Parse error');
      }
    }
  });

  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await Promise.allSettled([...inFlight]);
    process.exit(0);
  };

  process.stdin.on('end', () => {
    const trailing = buffer.trim();
    if (trailing) {
      try {
        track(JSON.parse(trailing));
      } catch {
        sendError(null, -32700, 'Parse error');
      }
    }
    void shutdown();
  });

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  startStdioServer();
}
