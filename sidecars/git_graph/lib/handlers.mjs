import {
  createCommit, discardFile, getBranches, getCommitDetail, getCommitFileDiff, getCommitLog,
  getRepoSummary, getStatus, getWorkingDiff, stageFiles, unstageFiles, validateRepo,
} from './git.mjs';
import { buildGraphLayout } from './graph.mjs';
import { addCustomRepo, discoverWorkspaces, removeCustomRepo } from './workspaces.mjs';

// Serialize writes from multiple views of the same worktree; Git retains its own index locking.
const pendingWrites = new Map();

async function writeRepo(repoPath, operation) {
  const root = await validateRepo(repoPath);
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const task = (pendingWrites.get(key) || Promise.resolve()).catch(() => {}).then(() => operation(root));
  pendingWrites.set(key, task);
  try {
    return await task;
  } finally {
    if (pendingWrites.get(key) === task) pendingWrites.delete(key);
  }
}

export function createHandlers() {
  const withRepo = (action) => async (data = {}) => {
    return { ok: true, ...await action(data.repoPath, data) };
  };
  const mutate = (action) => withRepo((repoPath, data) => writeRepo(repoPath, (root) => action(root, data)));

  return {
    '/api/workspaces': async () => ({ ok: true, ...await discoverWorkspaces() }),
    '/api/workspaces/add': async (data = {}) => ({ ok: true, ...await addCustomRepo(data.dirPath ?? data.repoPath) }),
    '/api/workspaces/remove': async (data = {}) => ({ ok: true, ...await removeCustomRepo(data.repoPath) }),
    '/api/repo/state': withRepo(async (repoPath, options) => {
      const [repo, branches, status, log] = await Promise.all([
        getRepoSummary(repoPath), getBranches(repoPath), getStatus(repoPath), getCommitLog(repoPath, options),
      ]);
      return {
        repo, branches, status,
        ...buildGraphLayout(log.commits, log.headHash), hasMore: log.hasMore,
      };
    }),
    '/api/repo/working-diff': withRepo(getWorkingDiff),
    '/api/repo/commit-detail': withRepo(getCommitDetail),
    '/api/repo/commit-file-diff': withRepo(getCommitFileDiff),
    '/api/repo/stage': mutate(stageFiles),
    '/api/repo/unstage': mutate(unstageFiles),
    '/api/repo/discard': mutate(discardFile),
    '/api/repo/commit': mutate(createCommit),
  };
}
