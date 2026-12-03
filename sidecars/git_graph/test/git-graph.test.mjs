import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import {
  createCommit, discardFile, getBranches, getCommitDetail, getCommitFileDiff, getCommitLog,
  getRepoSummary, getStatus, getWorkingDiff, normalizeDirectory, stageFiles, unstageFiles, validateRepo,
} from '../lib/git.mjs';
import { buildGraphLayout, parseRefs } from '../lib/graph.mjs';

function commit(hash, parents = [], refs = '') {
  return { hash, parents, refs };
}

test('graph keeps a linear history in one lane and highlights HEAD', () => {
  const graph = buildGraphLayout([
    commit('c', ['b'], 'HEAD -> main, origin/main, tag: v1.0, feature/x'),
    commit('b', ['a']),
    commit('a'),
  ], 'c');
  assert.equal(graph.maxLanes, 1);
  assert.deepEqual(graph.commits.map(({ lane, colorIndex, isHead }) => [lane, colorIndex, isHead]), [
    [0, 0, true], [0, 0, false], [0, 0, false],
  ]);
  assert.deepEqual(graph.commits.map(({ graphRow: row }) => [row.inLanes, row.outLanes]), [
    [[], [0]], [[0], [0]], [[0], []],
  ]);
  assert.deepEqual(graph.commits[0].parsedRefs, [
    { type: 'head', name: 'HEAD -> main', isCurrent: true },
    { type: 'remote', name: 'origin/main', isCurrent: false },
    { type: 'tag', name: 'v1.0', isCurrent: false },
    { type: 'local', name: 'feature/x', isCurrent: false },
  ]);
  assert.deepEqual(buildGraphLayout([], ''), { commits: [], maxLanes: 0 });
});

test('graph splits at a merge and joins an already active first parent', () => {
  const result = buildGraphLayout([
    commit('merge', ['main', 'topic']), commit('topic', ['base']),
    commit('main', ['base']), commit('base'),
  ], 'merge');
  const [merge, topic, main, base] = result.commits;
  assert.equal(result.maxLanes, 2);
  assert.equal(merge.isMerge, true);
  assert.deepEqual(merge.graphRow.outLanes, [0, 1]);
  assert.deepEqual(merge.graphRow.branchOutEdges, [{ fromLane: 0, toLane: 1, colorIndex: 1 }]);
  assert.deepEqual(topic.graphRow.passThroughLanes, [{ lane: 0, colorIndex: 0 }]);
  assert.deepEqual(main.graphRow.branchOutEdges, [{ fromLane: 0, toLane: 1, colorIndex: 0 }]);
  assert.equal(base.lane, 1);
  assert.deepEqual(base.graphRow.passThroughLanes, []);
});

test('graph maintains crossing rails, reuses freed lanes, and assigns eight colors deterministically', () => {
  const order = [
    commit('octopus', ['p0', 'p1', 'p2']),
    commit('p1', ['p2']), commit('new-tip', ['root']), commit('p0', ['root']),
    commit('p2', ['root']), commit('root'),
  ];
  const result = buildGraphLayout(order, 'p0');
  const [octopus, p1, newTip, p0, p2, root] = result.commits;
  assert.equal(result.maxLanes, 3);
  assert.deepEqual(octopus.graphRow.outLanes, [0, 1, 2]);
  assert.deepEqual(p1.graphRow.branchOutEdges, [{ fromLane: 1, toLane: 2, colorIndex: 1 }]);
  assert.deepEqual(p1.graphRow.passThroughLanes, [{ lane: 0, colorIndex: 0 }, { lane: 2, colorIndex: 2 }]);
  assert.equal(newTip.lane, 1);
  assert.equal(newTip.colorIndex, 3);
  assert.equal(p0.isHead, true);
  assert.deepEqual(p2.graphRow.outLanes, [1]);
  assert.equal(root.lane, 1);
  assert.deepEqual(result, buildGraphLayout(order, 'p0'));
  const independent = buildGraphLayout(Array.from({ length: 10 }, (_, i) => commit(String(i))), '');
  assert.equal(independent.maxLanes, 1);
  assert.deepEqual(independent.commits.map(({ colorIndex }) => colorIndex), [0, 1, 2, 3, 4, 5, 6, 7, 0, 1]);
});

test('full Git decorations distinguish local slashes, arbitrary remotes, tags, and detached HEAD', () => {
  assert.deepEqual(parseRefs('HEAD, refs/heads/origin/local, refs/remotes/company/x, tag: refs/tags/v2'), [
    { type: 'head', name: 'HEAD', isCurrent: true },
    { type: 'local', name: 'origin/local', isCurrent: false },
    { type: 'remote', name: 'company/x', isCurrent: false },
    { type: 'tag', name: 'v2', isCurrent: false },
  ]);
  assert.deepEqual(parseRefs(''), []);
});

test('normalizes Windows workspace URIs, extended paths, and drive roots', () => {
  assert.equal(normalizeDirectory(' file:///c:/work/My%20Repo/ '), 'C:\\work\\My Repo');
  assert.equal(normalizeDirectory('\\\\?\\d:\\Git\\Repo\\'), 'D:\\Git\\Repo');
  assert.equal(normalizeDirectory('//?/d:/Git/Repo/'), 'D:\\Git\\Repo');
  assert.equal(normalizeDirectory('file://server/share/work/'), '\\\\server\\share\\work');
  assert.equal(normalizeDirectory('c:/'), 'C:\\');
  assert.equal(normalizeDirectory('file:///c:/bad%ZZ'), '');
  assert.equal(normalizeDirectory('file:///c:/bad%00'), '');
});

function git(root, ...args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(new Error(args.join(' ') + '\n' + stderr, { cause: error }));
      else resolve(stdout.trim());
    });
  });
}

async function makeRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'agy-git-graph-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  await git(root, 'init', '-b', 'main');
  await git(root, 'config', 'user.name', 'Git Graph 测试');
  await git(root, 'config', 'user.email', 'git-graph@example.invalid');
  await git(root, 'config', 'commit.gpgSign', 'false');
  await git(root, 'config', 'core.autocrlf', 'false');
  return root;
}

function write(root, filePath, text) {
  writeFileSync(join(root, filePath), text);
}

test('unborn repo and Unicode file support status, working diff, stage, unstage, and root commit', async (t) => {
  const root = await makeRepo(t);
  const repo = await getRepoSummary(root);
  assert.equal(repo.branch, 'main');
  assert.equal(repo.detached, false);
  assert.equal(repo.headHash, '');
  assert.equal(repo.upstream, '');
  assert.deepEqual(await getBranches(root), { current: 'main', local: [], remote: [] });
  for (const scope of ['all', 'current']) {
    assert.deepEqual(await getCommitLog(root, { scope }), { commits: [], hasMore: false, headHash: '' });
  }
  assert.deepEqual(await getStatus(root), { staged: [], unstaged: [] });

  const filePath = '测试资料/中文 文件.txt';
  mkdirSync(join(root, '测试资料'));
  write(root, filePath, '你好，Git！\n第二行\n');
  assert.equal(await validateRepo(join(root, '测试资料')), repo.root);
  let status = await getStatus(root);
  assert.deepEqual(status.unstaged, [{
    path: filePath, dir: '测试资料', fileName: '中文 文件.txt', status: '?', untracked: true,
  }]);
  const diff = await getWorkingDiff(root, { filePath });
  assert.match(diff.diff, /--- \/dev\/null/);
  assert.match(diff.diff, /\+你好，Git！/);
  assert.match(diff.diff, /\+第二行/);
  assert.equal(diff.truncated, false);
  await stageFiles(root, { paths: [filePath] });
  status = await getStatus(root);
  assert.equal(status.staged[0].status, 'A');
  assert.match((await getWorkingDiff(root, { filePath, staged: true })).diff, /\+第二行/);
  await unstageFiles(root, { paths: [filePath] });
  assert.equal((await getStatus(root)).unstaged[0].untracked, true);
  await stageFiles(root, { all: true });
  write(root, filePath, '你好，Git！\n第二行\n新内容\n');
  await unstageFiles(root, { all: true });
  assert.equal((await getStatus(root)).unstaged[0].untracked, true);

  const { hash } = await createCommit(root, { message: '  初次提交  ', stageAllIfEmpty: true });
  const detail = await getCommitDetail(root, { hash });
  assert.equal(detail.subject, '初次提交');
  assert.equal(detail.author, 'Git Graph 测试');
  assert.equal(detail.body, '');
  assert.deepEqual(detail.parents, []);
  assert.deepEqual(detail.files.map(({ path, added, deleted, binary }) => ({ path, added, deleted, binary })), [
    { path: filePath, added: 3, deleted: 0, binary: false },
  ]);
  assert.match((await getCommitFileDiff(root, { hash, filePath })).diff, /\+新内容/);
  assert.deepEqual(await getStatus(root), { staged: [], unstaged: [] });
});

test('history supports branch scopes, search, pagination, detached HEAD, and merge diffs', async (t) => {
  const root = await makeRepo(t);
  write(root, 'base.txt', 'base\n');
  await createCommit(root, { message: 'Base commit', stageAllIfEmpty: true });
  await git(root, 'switch', '-c', 'feature/x');
  write(root, 'feature.txt', 'feature\n');
  const feature = await createCommit(root, { message: 'Feature NEEDLE [one]\n\nFeature body.', stageAllIfEmpty: true });
  await git(root, 'switch', 'main');
  write(root, 'main.txt', 'main\n');
  await createCommit(root, { message: 'Main work', stageAllIfEmpty: true });
  await git(root, 'merge', '--no-ff', 'feature/x', '-m', 'Merge feature');
  const merge = await git(root, 'rev-parse', 'HEAD');
  await git(root, 'update-ref', 'refs/remotes/company/feature', feature.hash);
  await git(root, 'symbolic-ref', 'refs/remotes/company/HEAD', 'refs/remotes/company/feature');
  await git(root, 'config', 'remote.company.fetch', '+refs/heads/*:refs/remotes/company/*');
  await git(root, 'config', 'branch.main.remote', 'company');
  await git(root, 'config', 'branch.main.merge', 'refs/heads/feature');
  await git(root, 'tag', 'v1', merge);
  await git(root, 'switch', '-c', 'topic');
  write(root, 'topic.txt', 'divergent\n');
  const topic = await createCommit(root, { message: 'Divergent tip', stageAllIfEmpty: true });
  await git(root, 'switch', 'main');

  const all = await getCommitLog(root);
  const current = await getCommitLog(root, { scope: 'current' });
  const summary = await getRepoSummary(root);
  assert.equal(summary.upstream, 'company/feature');
  assert.equal(summary.ahead, 2);
  assert.equal(summary.behind, 0);
  const branch = await getCommitLog(root, { scope: 'branch', branch: 'refs/remotes/company/feature' });
  assert.equal(all.headHash, merge);
  assert.equal(all.commits.length, 5);
  assert.equal(all.commits.some(({ hash }) => hash === topic.hash), true);
  assert.equal(current.commits.length, 4);
  assert.equal(current.commits.some(({ hash }) => hash === topic.hash), false);
  assert.deepEqual(branch.commits.map(({ subject }) => subject), ['Feature NEEDLE [one]', 'Base commit']);
  assert.deepEqual(await getBranches(root), {
    local: ['feature/x', 'main', 'topic'], remote: ['company/feature'], current: 'main',
  });
  const refs = parseRefs(current.commits[0].refs);
  assert.ok(refs.some(({ type, name }) => type === 'head' && name === 'HEAD -> main'));
  assert.ok(refs.some(({ type, name }) => type === 'tag' && name === 'v1'));
  assert.deepEqual((await getCommitLog(root, { search: 'needle [ONE]' })).commits.map(({ hash }) => hash), [feature.hash]);
  assert.deepEqual((await getCommitLog(root, { search: 'missing' })).commits, []);
  const page = await getCommitLog(root, { scope: 'current', limit: 1, skip: 1 });
  assert.equal(page.hasMore, true);
  assert.equal(page.commits[0].hash, current.commits[1].hash);
  const detail = await getCommitDetail(root, { hash: merge.slice(0, 7).toUpperCase() });
  assert.equal(detail.parents.length, 2);
  assert.equal(detail.files[0].path, 'feature.txt');
  assert.equal(detail.files[0].added, 1);
  assert.equal((await getCommitDetail(root, { hash: feature.hash })).body, 'Feature body.');
  assert.match((await getCommitFileDiff(root, { hash: merge, filePath: 'feature.txt' })).diff, /\+feature/);

  await git(root, 'switch', '--detach', feature.hash);
  write(root, 'detached.txt', 'detached only\n');
  const detachedCommit = await createCommit(root, { message: 'Unreferenced detached commit', stageAllIfEmpty: true });
  const detached = await getRepoSummary(root);
  assert.equal(detached.detached, true);
  assert.equal(detached.branch, detachedCommit.hash.slice(0, 7));
  assert.ok((await getCommitLog(root)).commits.some(({ hash }) => hash === detachedCommit.hash));
});

test('rename records, binary files, capped UTF-8 diff, and literal pathspecs', async (t) => {
  const root = await makeRepo(t);
  const original = '旧名.txt';
  const renamed = '[新名].txt';
  write(root, original, 'keep\n');
  write(root, '新.txt', 'unrelated\n');
  await createCommit(root, { message: 'Base', stageAllIfEmpty: true });
  renameSync(join(root, original), join(root, renamed));
  await stageFiles(root, { all: true });
  const [rename] = (await getStatus(root)).staged;
  assert.equal(rename.status, 'R');
  assert.equal(rename.path, renamed);
  assert.equal(rename.origPath, original);
  assert.match((await getWorkingDiff(root, { filePath: renamed, staged: true })).diff, /rename from 旧名.txt/);
  await unstageFiles(root, { paths: [renamed] });
  assert.equal((await getStatus(root)).staged.length, 0);
  await stageFiles(root, { paths: [original, renamed] });
  write(root, 'binary.dat', Buffer.from([65, 0, 66]));
  assert.deepEqual(await getWorkingDiff(root, { filePath: 'binary.dat' }), {
    diff: '', binary: true, truncated: false,
  });
  await stageFiles(root, { paths: ['binary.dat'] });
  const { hash } = await createCommit(root, { message: 'Rename and binary' });
  const { files } = await getCommitDetail(root, { hash });
  assert.deepEqual(files.find(({ path }) => path === renamed), {
    path: renamed, origPath: original, status: 'R', added: 0, deleted: 0, binary: false,
  });
  assert.deepEqual(files.find(({ path }) => path === 'binary.dat'), {
    path: 'binary.dat', origPath: undefined, status: 'A', added: null, deleted: null, binary: true,
  });
  assert.match((await getCommitFileDiff(root, { hash, filePath: renamed, origPath: original })).diff, /rename to \[新名\].txt/);

  write(root, 'large.txt', '汉\n'.repeat(80000));
  const large = await getWorkingDiff(root, { filePath: 'large.txt' });
  assert.equal(large.truncated, true);
  assert.ok(Buffer.byteLength(large.diff) <= 200 * 1024);
  assert.doesNotMatch(large.diff, /\uFFFD/);
  await stageFiles(root, { paths: ['large.txt'] });
  assert.equal((await getWorkingDiff(root, { filePath: 'large.txt', staged: true })).truncated, true);

  write(root, '新.txt', 'other edit\n');
  write(root, renamed, 'literal edit\n');
  await stageFiles(root, { paths: [renamed] });
  assert.deepEqual((await getStatus(root)).unstaged.map(({ path }) => path), ['新.txt']);
  await discardFile(root, { filePath: '新.txt' });
  assert.equal(readFileSync(join(root, '新.txt'), 'utf8'), 'unrelated\n');
  write(root, 'discard.tmp', 'one-use\n');
  await discardFile(root, { filePath: 'discard.tmp', untracked: true });
  assert.throws(() => readFileSync(join(root, 'discard.tmp')), { code: 'ENOENT' });
  await assert.rejects(discardFile(root, { filePath: renamed, untracked: true }), /已不再是未跟踪/);
});

test('unmerged paths and unsafe inputs are handled explicitly', async (t) => {
  const root = await makeRepo(t);
  write(root, 'conflict.txt', 'base\n');
  const { hash } = await createCommit(root, { message: 'Base', stageAllIfEmpty: true });
  await git(root, 'switch', '-c', 'topic');
  write(root, 'conflict.txt', 'topic\n');
  await createCommit(root, { message: 'Topic', stageAllIfEmpty: true });
  await git(root, 'switch', 'main');
  write(root, 'conflict.txt', 'main\n');
  await createCommit(root, { message: 'Main', stageAllIfEmpty: true });
  await assert.rejects(git(root, 'merge', 'topic'));
  const { staged, unstaged } = await getStatus(root);
  assert.equal(staged[0].conflict, 'UU');
  assert.equal(unstaged[0].status, 'U');
  assert.match((await getWorkingDiff(root, { filePath: 'conflict.txt' })).diff, /<{7}/);
  for (const filePath of ['../etc/passwd', 'internal/../conflict.txt', 'C:\\Windows\\system.ini', '.git/config']) {
    await assert.rejects(getWorkingDiff(root, { filePath }), /路径/);
    await assert.rejects(discardFile(root, { filePath, untracked: true }), /路径/);
  }
  await assert.rejects(getCommitDetail(root, { hash: 'HEAD' }), /提交哈希/);
  await assert.rejects(getCommitFileDiff(root, { hash: hash + ';', filePath: 'conflict.txt' }), /提交哈希/);
  await assert.rejects(getCommitLog(root, { scope: 'branch', branch: '--upload-pack=oops' }), /无效的分支/);
  await assert.rejects(getCommitLog(root, { scope: 'branch', branch: 'refs/tags/not-a-branch' }), /找不到该分支/);
  await assert.rejects(createCommit(root, { message: '    ' }), /提交信息/);
});

function startServer(t, root) {
  const server = fileURLToPath(new URL('../server.mjs', import.meta.url));
  const child = spawn(process.execPath, [server, '--standalone', '--port', '0'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ANTIGRAVITY_EXECUTABLE_DATA_DIR: join(root, '.git', 'sidecar-test') },
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
  });
  return new Promise((resolve, reject) => {
    let stderr = '';
    let stdout = '';
    const timer = setTimeout(() => reject(new Error('Sidecar READY timeout\n' + stderr)), 10000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/^READY (http:\/\/127\.0\.0\.1:\d+)\r?$/m);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      reject(new Error('Sidecar exited with code ' + code + '\n' + stderr));
    });
  });
}

test('standalone serves HTML and the shared Git routes end to end', async (t) => {
  const root = await makeRepo(t);
  write(root, 'demo.txt', 'demo\n');
  const { hash } = await createCommit(root, { message: 'HTTP test <demo>', stageAllIfEmpty: true });
  const address = await startServer(t, root);
  const post = (route, data, extraHeaders = {}) => fetch(address + '/api/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(5000),
  });
  const response = await fetch(address + '/', { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const html = await response.text();
  assert.match(html, /<title>Git Graph<\/title>/);
  assert.doesNotMatch(html, /__POWERTOOLS_FONT_CSS__|<script[^>]+src=/);
  assert.doesNotThrow(() => new Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]));

  const stateResponse = await post('repo/state', { repoPath: root });
  assert.equal(stateResponse.status, 200);
  const state = await stateResponse.json();
  assert.equal(state.ok, true);
  assert.equal(state.repo.headHash, hash);
  assert.equal(state.commits[0].isHead, true);
  assert.equal(state.maxLanes, 1);
  const detailResponse = await post('repo/commit-detail', { repoPath: root, hash });
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.subject, 'HTTP test <demo>');
  assert.equal(detail.files[0].path, 'demo.txt');

  const addedResponse = await post('workspaces/add', { dirPath: root });
  assert.equal(addedResponse.status, 200);
  const added = await addedResponse.json();
  assert.equal(added.repo.isCustom, true);
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.git', 'sidecar-test', 'repos.json'))), [state.repo.root]);
  const removedResponse = await post('workspaces/remove', { repoPath: root });
  assert.equal(removedResponse.status, 200);
  assert.equal((await removedResponse.json()).removed, true);

  const invalid = await post('repo/commit-detail', { repoPath: root, hash: 'HEAD' });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).ok, false);
  const oversized = await post('repo/state', { repoPath: 'x'.repeat(1024 * 1024) });
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /1 MB/);
  const foreignOrigin = await post('repo/state', { repoPath: root }, { Origin: 'http://example.invalid' });
  assert.equal(foreignOrigin.status, 400);
  assert.equal((await foreignOrigin.json()).ok, false);
});

test('CLI supports --version, install, status, and uninstall without copying tests', async (t) => {
  const cliPath = fileURLToPath(new URL('../../../bin/cli.mjs', import.meta.url));
  const pkgVersion = JSON.parse(
    readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'),
  ).version;
  const pluginsDir = mkdtempSync(join(tmpdir(), 'agy-git-graph-cli-'));
  t.after(() => rmSync(pluginsDir, { recursive: true, force: true, maxRetries: 4 }));

  const runCli = (...args) => new Promise((resolve, reject) => {
    execFile(process.execPath, [cliPath, ...args], { windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(new Error(args.join(' ') + '\n' + stderr, { cause: error }));
      else resolve(stdout.trim());
    });
  });

  assert.equal(await runCli('--version'), pkgVersion);

  const installOut = await runCli('install', '--dir', pluginsDir);
  const installedRoot = join(pluginsDir, 'agy-git-graph');
  assert.match(installOut, /Installed agy-git-graph/);
  assert.equal(existsSync(join(installedRoot, 'plugin.json')), true);
  assert.equal(existsSync(join(installedRoot, 'mcp_config.json')), true);
  assert.equal(existsSync(join(installedRoot, 'mcp', 'server.mjs')), true);
  assert.equal(existsSync(join(installedRoot, 'mcp', 'ext-apps-bridge.js')), true);
  assert.equal(existsSync(join(installedRoot, 'sidecars', 'git_graph', 'server.mjs')), true);
  assert.equal(existsSync(join(installedRoot, 'sidecars', 'git_graph', 'lib', 'git.mjs')), true);
  assert.equal(existsSync(join(installedRoot, 'skills', 'agy-git-graph', 'SKILL.md')), true);
  assert.equal(existsSync(join(installedRoot, 'sidecars', 'git_graph', 'test')), false);

  const statusOut = await runCli('status', '--dir', pluginsDir);
  assert.match(statusOut, new RegExp('v' + pkgVersion.replace(/\./g, '\\.')));

  const uninstallOut = await runCli('uninstall', '--dir', pluginsDir);
  assert.match(uninstallOut, /Removed agy-git-graph/);
  assert.equal(existsSync(installedRoot), false);
});

test('MCP App server exposes global entrypoint, valid ui:// HTML, and Git RPCs over stdio', async (t) => {
  const root = await makeRepo(t);
  write(root, 'mcp.txt', 'hello mcp\n');
  const { hash } = await createCommit(root, { message: 'MCP commit', stageAllIfEmpty: true });

  const mcpServerPath = fileURLToPath(new URL('../../../mcp/server.mjs', import.meta.url));
  const child = spawn(process.execPath, [mcpServerPath], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  t.after(async () => {
    try { child.stdin.end(); } catch {}
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
  });

  const pending = new Map();
  let buffer = '';
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const wait = pending.get(msg.id);
      if (wait) {
        pending.delete(msg.id);
        wait.resolve(msg);
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`MCP RPC timeout on ${method}: ${stderr}`));
    }, 10000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  const init = await rpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1' } });
  assert.ok(init.capabilities.tools);
  assert.ok(init.capabilities.resources);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const { tools } = await rpc('tools/list');
  const openTool = tools.find((item) => item.name === 'open_git_graph');
  const rpcTool = tools.find((item) => item.name === 'git_graph_rpc');
  assert.equal(openTool._meta.ui.resourceUri, 'ui://git-graph/app.html');
  assert.deepEqual(openTool._meta['com.google.antigravity/ui'].entrypoints, [{ type: 'global', title: 'Git Graph' }]);
  assert.deepEqual(rpcTool._meta.ui.visibility, ['app']);

  const { resources } = await rpc('resources/list');
  assert.equal(resources[0].uri, 'ui://git-graph/app.html');
  assert.equal(resources[0].mimeType, 'text/html;profile=mcp-app');

  const { contents } = await rpc('resources/read', { uri: 'ui://git-graph/app.html' });
  assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
  const html = contents[0].text;
  assert.ok(Buffer.byteLength(html, 'utf8') < 10 * 1024 * 1024);
  assert.match(html, /__AGY_MCP_EXT_APPS__/);
  assert.doesNotMatch(html, /<!--__MCP_APP_BRIDGE__-->/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  assert.doesNotThrow(() => new Script(scripts[1][1]));

  const opened = await rpc('tools/call', { name: 'open_git_graph', arguments: {} });
  assert.equal(opened.structuredContent.ok, true);
  assert.ok(Array.isArray(opened.structuredContent.repos));

  const stateRes = await rpc('tools/call', {
    name: 'git_graph_rpc',
    arguments: { route: 'repo/state', payload: { repoPath: root } },
  });
  assert.equal(stateRes.isError, undefined);
  assert.equal(stateRes.structuredContent.ok, true);
  assert.equal(stateRes.structuredContent.repo.headHash, hash);

  const detailRes = await rpc('tools/call', {
    name: 'git_graph_rpc',
    arguments: { route: 'repo/commit-detail', payload: { repoPath: root, hash } },
  });
  assert.equal(detailRes.structuredContent.ok, true);
  assert.equal(detailRes.structuredContent.subject, 'MCP commit');

  const badRoute = await rpc('tools/call', {
    name: 'git_graph_rpc',
    arguments: { route: 'repo/nonexistent', payload: {} },
  });
  assert.equal(badRoute.isError, true);
});
