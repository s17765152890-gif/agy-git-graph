import { execFile } from 'node:child_process';
import {
  closeSync, lstatSync, openSync, readlinkSync, readSync, realpathSync, rmSync, statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, posix, relative, resolve, sep, win32 } from 'node:path';

const DIFF_LIMIT = 200 * 1024;
const LOG_FORMAT = '%H%x00%h%x00%P%x00%D%x00%an%x00%ae%x00%at%x00%s';
const DIFF_OPTIONS = ['--no-color', '--no-ext-diff', '--no-textconv'];
const CONFLICTS = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

export class InputError extends Error {}

function git(root, args, encoding = 'utf8') {
  return new Promise((resolveOutput, reject) => {
    execFile('git', [
      '--no-pager', '--no-optional-locks', '--literal-pathspecs',
      '-c', 'core.quotepath=false', '-c', 'i18n.logOutputEncoding=utf-8',
      '-C', root, ...args,
    ], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding }, (error, stdout, stderr) => {
      if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' &&
          encoding === 'buffer' && stdout.length > DIFF_LIMIT) {
        resolveOutput(stdout);
      } else if (error) {
        const message = stderr.toString().trim();
        reject(message ? new Error(message) : error);
      } else {
        resolveOutput(stdout);
      }
    });
  });
}

export function normalizeDirectory(value) {
  if (typeof value !== 'string' || value.includes('\0')) return '';
  let path = value.trim();
  if (!path) return '';
  if (/^file:\/\//i.test(path)) {
    try {
      const uri = new URL(path);
      if (/%(?:2f|5c)/i.test(uri.pathname)) return '';
      path = decodeURIComponent(uri.pathname);
      if (uri.hostname) path = '//' + uri.hostname + path;
      else if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
    } catch {
      return '';
    }
  }
  if (/^[\\/]{2}\?[\\/]/.test(path)) {
    path = path.slice(4).replace(/^UNC[\\/]/i, '\\\\');
  }
  if (!path || path.includes('\0')) return '';
  if (process.platform === 'win32' || /^[a-z]:[\\/]|^[\\/]{2}[^\\/]/i.test(path)) {
    path = win32.normalize(path).replace(/^[a-z]:/i, (drive) => drive.toUpperCase());
    return path.length > win32.parse(path).root.length ? path.replace(/[\\]+$/, '') : path;
  }
  return path ? posix.normalize(path).replace(/(.+)\/$/, '$1') : '';
}

export async function validateRepo(repoPath) {
  const path = normalizeDirectory(repoPath);
  if (!path || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
    throw new InputError('请选择存在的 Git 仓库目录。');
  }
  let root;
  try {
    root = await git(path, ['rev-parse', '--show-toplevel']);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Git is required on PATH.');
    throw new InputError(error.message || '该目录不在 Git 仓库中。');
  }
  return normalizeDirectory(realpathSync(root.replace(/\r?\n$/, '')));
}

function isInside(root, target) {
  const rest = relative(root, target);
  return rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
}

export function validateRelPath(repoRoot, relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0') ||
      isAbsolute(relPath) || win32.isAbsolute(relPath) || /^[a-z]:/i.test(relPath)) {
    throw new InputError('无效的相对文件路径。');
  }
  const parts = relPath.split(process.platform === 'win32' ? /[\\/]/ : /\//);
  if (parts.some((part) => part === '..' || /^\.git$/i.test(part) ||
      (process.platform === 'win32' && /[:]|[. ]$/.test(part) && part !== '.'))) {
    throw new InputError('文件路径必须位于 Git 工作区内。');
  }
  const clean = parts.filter((part) => part && part !== '.').join('/');
  const absolute = resolve(repoRoot, clean);
  if (!clean || !isInside(repoRoot, absolute)) {
    throw new InputError('文件路径必须位于 Git 工作区内。');
  }
  // Check real parents too. The final component may be a Git-tracked symlink.
  for (let parent = dirname(absolute); parent !== repoRoot; parent = dirname(parent)) {
    if (!lstatSync(parent, { throwIfNoEntry: false })) continue;
    if (!isInside(repoRoot, realpathSync(parent))) {
      throw new InputError('文件路径指向 Git 工作区之外。');
    }
    break;
  }
  return clean;
}

export function validateCommitHash(hash) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{4,40}$/i.test(hash)) {
    throw new InputError('无效的提交哈希。');
  }
  return hash.toLowerCase();
}

async function commitHash(root, hash) {
  const checked = validateCommitHash(hash);
  const fullHash = (await git(root, ['rev-parse', '--verify', '--end-of-options', checked + '^{commit}'])
    .catch(() => '')).trim();
  if (!fullHash.startsWith(checked)) throw new InputError('找不到该提交。');
  return fullHash;
}

export async function validateBranchRef(root, branch) {
  if (typeof branch !== 'string' || !branch || branch.startsWith('-') || branch.includes('\0')) {
    throw new InputError('无效的分支。');
  }
  // UI values carry full namespaces to distinguish equally named local and remote branches.
  const explicit = /^refs\/(?:heads|remotes)\//.test(branch);
  const refs = explicit ? [branch] : ['refs/heads/' + branch, 'refs/remotes/' + branch];
  for (const ref of refs) {
    if (await git(root, ['show-ref', '--verify', '--quiet', '--', ref]).then(() => true, () => false)) {
      return ref;
    }
  }
  throw new InputError('找不到该分支。');
}

function optionalRef(root, args) {
  return git(root, args).then((value) => value.trim(), () => '');
}

function getHead(root) {
  return optionalRef(root, ['rev-parse', '--verify', 'HEAD']);
}

export async function getRepoSummary(repoPath) {
  const root = await validateRepo(repoPath);
  const [symbolic, headHash, upstream] = await Promise.all([
    optionalRef(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    getHead(root),
    optionalRef(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
  ]);
  const counts = upstream && headHash
    ? await optionalRef(root, ['rev-list', '--left-right', '--count', '@{u}...HEAD'])
    : '';
  const [behind = 0, ahead = 0] = counts ? counts.split(/\s+/).map(Number) : [];
  return {
    root, name: basename(root) || root, headHash, upstream, ahead, behind,
    branch: symbolic || headHash.slice(0, 7), detached: !symbolic && Boolean(headHash),
  };
}

export async function getBranches(repoPath) {
  const root = await validateRepo(repoPath);
  const [raw, current] = await Promise.all([
    git(root, ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/heads', 'refs/remotes']),
    optionalRef(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
  ]);
  const local = [];
  const remote = [];
  for (const line of raw.split(/\r?\n/).filter(Boolean)) {
    const [ref, symbolic] = line.split('\0');
    if (symbolic) continue;
    if (ref.startsWith('refs/heads/')) local.push(ref.slice('refs/heads/'.length));
    if (ref.startsWith('refs/remotes/')) remote.push(ref.slice('refs/remotes/'.length));
  }
  return { local, remote, current };
}

async function readStatus(root) {
  const raw = await git(root, ['status', '--porcelain=v1', '-z', '-uall', '--find-renames']);
  const records = raw.split('\0');
  const staged = [];
  const unstaged = [];
  for (let i = 0; i < records.length - 1; i++) {
    const record = records[i];
    const xy = record.slice(0, 2);
    const [index, tree] = xy;
    const path = record.slice(3);
    const dir = posix.dirname(path);
    const item = { path, dir: dir === '.' ? '' : dir, fileName: posix.basename(path) };
    if (/[RC]/.test(xy)) item.origPath = records[++i];
    if (xy === '??') {
      unstaged.push({ ...item, status: '?', untracked: true });
    } else if (CONFLICTS.has(xy)) {
      staged.push({ ...item, status: 'U', conflict: xy });
      unstaged.push({ ...item, status: 'U', conflict: xy });
    } else {
      if (index !== ' ') staged.push({ ...item, status: index });
      if (tree !== ' ') unstaged.push({ ...item, status: tree });
    }
  }
  return { staged, unstaged };
}

export async function getStatus(repoPath) {
  return readStatus(await validateRepo(repoPath));
}

function metadata(fields) {
  const [hash, shortHash, parents, refs, author, email, timestamp, subject] = fields;
  return {
    hash, shortHash, parents: parents ? parents.split(' ') : [], refs,
    author, email, timestamp: Number(timestamp), subject,
  };
}

export async function getCommitLog(repoPath, {
  scope = 'all', branch = '', limit = 80, skip = 0, search = '',
} = {}) {
  if (!['all', 'current', 'branch'].includes(scope) || !Number.isSafeInteger(limit) ||
      limit < 1 || limit >= 2147483647 || !Number.isSafeInteger(skip) || skip < 0 ||
      skip >= 2147483647 || typeof search !== 'string' || search.includes('\0')) {
    throw new InputError('无效的提交图筛选选项。');
  }
  const root = await validateRepo(repoPath);
  const headHash = await getHead(root);
  const revisions = [];
  if (scope === 'branch') revisions.push(await validateBranchRef(root, branch));
  if (scope === 'current' && headHash) revisions.push('HEAD');
  if (scope === 'all') {
    revisions.push('--all');
    if (headHash) revisions.push('HEAD');
    else if (!(await git(root, ['for-each-ref', '--count=1', '--format=%(refname)'])).trim()) {
      return { commits: [], hasMore: false, headHash };
    }
  }
  if (!revisions.length) return { commits: [], hasMore: false, headHash };

  const args = [
    'log', '--date-order', '--topo-order', '--decorate=full', '-z',
    '--format=tformat:' + LOG_FORMAT, '--max-count=' + (limit + 1), '--skip=' + skip,
  ];
  if (search.trim()) args.push('--grep=' + search.trim(), '-i', '--regexp-ignore-case', '--fixed-strings');
  const raw = await git(root, [...args, ...revisions, '--']);
  const fields = raw.split('\0');
  const commits = [];
  for (let i = 0; i + 7 < fields.length; i += 8) commits.push(metadata(fields.slice(i, i + 8)));
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit, headHash };
}

function diffResult(bytes) {
  const truncated = bytes.length > DIFF_LIMIT;
  const diff = new TextDecoder().decode(bytes.subarray(0, DIFF_LIMIT), { stream: truncated });
  const binary = /^(?:Binary files .* differ|GIT binary patch)$/m.test(diff);
  return { diff: binary ? '' : diff, binary, truncated };
}

async function isUntracked(root, path) {
  const raw = await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', path]);
  return raw.split('\0').includes(path);
}

function untrackedDiff(root, path) {
  const absolute = resolve(root, path);
  const stat = lstatSync(absolute);
  let bytes;
  if (stat.isSymbolicLink()) {
    bytes = Buffer.from(readlinkSync(absolute));
  } else {
    if (!stat.isFile()) throw new InputError('只能预览普通文件或符号链接。');
    const descriptor = openSync(absolute, 'r');
    try {
      const buffer = Buffer.alloc(DIFF_LIMIT + 1);
      let size = 0;
      while (size < buffer.length) {
        const read = readSync(descriptor, buffer, size, buffer.length - size, null);
        if (!read) break;
        size += read;
      }
      bytes = buffer.subarray(0, size);
    } finally {
      closeSync(descriptor);
    }
  }
  if (bytes.includes(0)) return { binary: true, diff: '', truncated: bytes.length > DIFF_LIMIT };
  const truncated = bytes.length > DIFF_LIMIT;
  const contents = new TextDecoder().decode(bytes.subarray(0, DIFF_LIMIT), { stream: truncated });
  const endsInNewline = contents.endsWith('\n');
  const lines = contents ? contents.split('\n') : [];
  if (endsInNewline) lines.pop();
  const label = /[\t\r\n"\\]/.test(path) ? JSON.stringify('b/' + path) : 'b/' + path;
  const header = ['diff --git /dev/null ' + label, '--- /dev/null', '+++ ' + label];
  if (lines.length) header.push('@@ -0,0 +1,' + lines.length + ' @@');
  const patch = header.concat(lines.map((line) => '+' + line));
  if (lines.length && !endsInNewline && !truncated) patch.push('\\ No newline at end of file');
  const result = diffResult(Buffer.from(patch.join('\n') + '\n'));
  return { ...result, binary: false, truncated: truncated || result.truncated };
}

function pathsForChange(root, path, item) {
  return item?.origPath && /[RC]/.test(item.status)
    ? [validateRelPath(root, item.origPath), path]
    : [path];
}

export async function getWorkingDiff(repoPath, { filePath, staged = false }) {
  const root = await validateRepo(repoPath);
  const path = validateRelPath(root, filePath);
  if (!staged && await isUntracked(root, path)) return untrackedDiff(root, path);
  const status = await readStatus(root);
  const item = (staged ? status.staged : status.unstaged).find((change) => change.path === path);
  const paths = pathsForChange(root, path, item);
  const args = staged ? ['diff', '--cached'] : ['diff'];
  return diffResult(await git(root, [...args, ...DIFF_OPTIONS, '-M', '--', ...paths], 'buffer'));
}

const SHOW_OPTIONS = ['--root', '--diff-merges=first-parent', '-M', ...DIFF_OPTIONS];

export async function getCommitDetail(repoPath, { hash }) {
  const root = await validateRepo(repoPath);
  const fullHash = await commitHash(root, hash);
  const [record, stats, names] = await Promise.all([
    git(root, ['show', '-s', '-z', '--decorate=full', '--format=tformat:' + LOG_FORMAT + '%x00%b', fullHash, '--']),
    git(root, ['show', ...SHOW_OPTIONS, '--numstat', '-z', '--format=', fullHash, '--']),
    git(root, ['show', ...SHOW_OPTIONS, '--name-status', '-z', '--format=', fullHash, '--']),
  ]);
  const counts = new Map();
  const entries = stats.split('\0');
  for (let i = 0; i < entries.length - 1; i++) {
    const [added, deleted, ...pathParts] = entries[i].split('\t');
    let path = pathParts.join('\t');
    if (!path) {
      // Renames have old and new NUL-separated paths.
      i += 2;
      path = entries[i];
    }
    const binary = added === '-' || deleted === '-';
    counts.set(path, { added: binary ? null : Number(added), deleted: binary ? null : Number(deleted), binary });
  }
  const fields = names.split('\0');
  const files = [];
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i++][0];
    const origPath = /[RC]/.test(status) ? fields[i++] : undefined;
    const path = fields[i++];
    files.push({ path, origPath, status, ...counts.get(path) });
  }
  const details = record.split('\0');
  return { ...metadata(details), body: details[8].replace(/\r?\n$/, ''), files };
}

export async function getCommitFileDiff(repoPath, { hash, filePath, origPath }) {
  const root = await validateRepo(repoPath);
  const path = validateRelPath(root, filePath);
  const paths = origPath === undefined ? [path] : [validateRelPath(root, origPath), path];
  const fullHash = await commitHash(root, hash);
  return diffResult(await git(root, ['show', '--format=', '--patch', ...SHOW_OPTIONS, fullHash, '--', ...paths], 'buffer'));
}

function checkedPaths(root, paths) {
  if (!Array.isArray(paths) || paths.length === 0) throw new InputError('请选择文件。');
  return [...new Set(paths.map((path) => validateRelPath(root, path)))];
}

export async function stageFiles(repoPath, { paths, all = false }) {
  const root = await validateRepo(repoPath);
  await git(root, all === true ? ['add', '-A'] : ['add', '--', ...checkedPaths(root, paths)]);
}

export async function unstageFiles(repoPath, { paths, all = false }) {
  const root = await validateRepo(repoPath);
  const head = await getHead(root);
  if (all === true) {
    await git(root, head ? ['reset', '-q', 'HEAD'] : ['rm', '-q', '--cached', '-r', '-f', '--ignore-unmatch', '--', '.']);
    return;
  }
  const targets = checkedPaths(root, paths);
  const { staged } = await readStatus(root);
  const expanded = new Set(targets.flatMap((path) => {
    const item = staged.find((entry) => entry.path === path);
    // A copy does not stage any removal of the source.
    return item?.status === 'R' ? pathsForChange(root, path, item) : [path];
  }));
  const args = head ? ['reset', '-q', 'HEAD'] : ['rm', '-q', '--cached', '-f', '--ignore-unmatch'];
  await git(root, [...args, '--', ...expanded]);
}

export async function discardFile(repoPath, { filePath, untracked = false }) {
  const root = await validateRepo(repoPath);
  const path = validateRelPath(root, filePath);
  if (untracked === true) {
    if (!await isUntracked(root, path)) throw new InputError('该文件已不再是未跟踪文件。');
    const absolute = resolve(root, path);
    const stat = lstatSync(absolute);
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new InputError('只能删除单个文件。');
    rmSync(absolute);
  } else {
    await git(root, ['checkout', '--', path]);
  }
}

export async function createCommit(repoPath, { message, stageAllIfEmpty = false }) {
  if (typeof message !== 'string' || !message.trim() || message.includes('\0')) {
    throw new InputError('请输入提交信息。');
  }
  const root = await validateRepo(repoPath);
  const { staged } = await readStatus(root);
  if (!staged.length && stageAllIfEmpty === true) await git(root, ['add', '-A']);
  await git(root, ['commit', '-m', message.trim()]);
  return { hash: await getHead(root) };
}
