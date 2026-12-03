import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeDirectory, validateRepo } from './git.mjs';

const AGY_DIR = join(homedir(), '.gemini', 'antigravity');
const SUMMARY_DB = join(AGY_DIR, 'conversation_summaries.db');
export const DATA_DIR = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ||
  join(AGY_DIR, 'sidecar_data', 'agy-git-graph', 'git_graph');
const REPOS_FILE = join(DATA_DIR, 'repos.json');

function pathKey(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

function workspaceUris(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (typeof parsed === 'string') return [parsed];
  } catch {
    return [raw];
  }
  return [];
}

async function conversationDirectories() {
  const address = process.env.ANTIGRAVITY_LS_ADDRESS;
  if (!address) return [];
  try {
    const response = await fetch('http://' + address + '/product.v1.ConversationService/ListConversations', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': process.env.ANTIGRAVITY_CSRF_TOKEN || '',
      },
      body: JSON.stringify({ pageSize: 100, includeArchived: false }),
    });
    if (!response.ok) return [];
    const { conversations = [] } = await response.json();
    const time = (entry) => Date.parse(entry?.state?.lastModifiedTime || '') || 0;
    return conversations.sort((left, right) => time(right) - time(left))
      .flatMap((entry) => workspaceUris(entry?.metadata?.workspaceUris));
  } catch {
    return [];
  }
}

function summaryDirectories() {
  if (!existsSync(SUMMARY_DB)) return [];
  let temp;
  let db;
  try {
    temp = mkdtempSync(join(tmpdir(), 'agy-git-graph-db-'));
    const snapshot = join(temp, basename(SUMMARY_DB));
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        copyFileSync(SUMMARY_DB + suffix, snapshot + suffix);
      } catch (error) {
        if (!suffix || error.code !== 'ENOENT') throw error;
      }
    }
    db = new DatabaseSync(snapshot, { readOnly: true });
    const rows = db.prepare(
      'SELECT workspace_uris, last_modified_time FROM conversation_summaries ' +
      'ORDER BY last_modified_time DESC LIMIT 200',
    ).all();
    return rows.flatMap((row) => workspaceUris(row.workspace_uris));
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } finally {
      if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

function readCustomRepos() {
  try {
    const repos = JSON.parse(readFileSync(REPOS_FILE, 'utf8'));
    if (!Array.isArray(repos)) throw new Error('repos.json must contain a list of repositories.');
    return repos.map(normalizeDirectory).filter(Boolean);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function saveCustomRepos(repos) {
  mkdirSync(DATA_DIR, { recursive: true });
  const temp = REPOS_FILE + '.' + process.pid + '.tmp';
  try {
    writeFileSync(temp, JSON.stringify(repos, null, 2) + '\n');
    renameSync(temp, REPOS_FILE);
  } finally {
    rmSync(temp, { force: true });
  }
}

function repoInfo(path, source, isCustom = source === 'custom') {
  return { path, name: basename(path) || path, source, isCustom };
}

export async function discoverWorkspaces() {
  const fromService = conversationDirectories();
  const fromDatabase = summaryDirectories();
  let custom = [];
  try {
    custom = readCustomRepos();
  } catch {
    // A damaged custom list should not hide the discovered workspaces.
  }

  const candidates = new Map();
  for (const [dirs, source] of [[await fromService, 'conversation'], [fromDatabase, 'database'], [custom, 'custom']]) {
    for (const raw of dirs) {
      const path = normalizeDirectory(raw);
      if (!path) continue;
      const key = pathKey(path);
      const prior = candidates.get(key);
      if (!prior) candidates.set(key, repoInfo(path, source));
      else if (source === 'custom') prior.isCustom = true;
    }
  }

  const repos = new Map();
  const ordered = [...candidates.values()];
  // Bound simultaneous Git processes when the database contains many workspaces.
  for (let offset = 0; offset < ordered.length; offset += 8) {
    const batch = ordered.slice(offset, offset + 8);
    const roots = await Promise.all(batch.map(({ path }) => validateRepo(path).catch(() => '')));
    for (const [index, root] of roots.entries()) {
      if (!root) continue;
      const candidate = batch[index];
      const key = pathKey(root);
      const prior = repos.get(key);
      if (!prior) repos.set(key, repoInfo(root, candidate.source, candidate.isCustom));
      else if (candidate.isCustom) prior.isCustom = true;
    }
  }
  return { repos: [...repos.values()] };
}

export async function addCustomRepo(dirPath) {
  const root = await validateRepo(dirPath);
  const custom = readCustomRepos();
  if (!custom.some((path) => pathKey(path) === pathKey(root))) saveCustomRepos([...custom, root]);
  return { repo: repoInfo(root, 'custom') };
}

export async function removeCustomRepo(repoPath) {
  const root = await validateRepo(repoPath);
  const custom = readCustomRepos();
  const remaining = custom.filter((path) => pathKey(path) !== pathKey(root));
  if (remaining.length !== custom.length) saveCustomRepos(remaining);
  return { path: root, removed: remaining.length !== custom.length };
}
