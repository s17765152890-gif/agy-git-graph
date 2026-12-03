#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_NAME = 'agy-git-graph';
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG_JSON = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));

function pathKey(p) {
  let resolved = resolve(p);
  try {
    resolved = realpathSync(resolved);
  } catch {
    // Keep resolved path when target does not exist yet.
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function getFlagValue(args, flag) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) return args[i + 1];
    if (args[i].startsWith(flag + '=')) return args[i].slice(flag.length + 1);
  }
  return '';
}

function resolvePluginsDir(args) {
  const custom = getFlagValue(args, '--dir');
  return custom ? resolve(custom) : join(homedir(), '.gemini', 'config', 'plugins');
}

function printHelp() {
  console.log(`agy-git-graph v${PKG_JSON.version}

Usage:
  agy-git-graph [install] [--dir <pluginsDir>]    Install plugin into Antigravity plugins directory
  agy-git-graph uninstall [--dir <pluginsDir>]    Remove installed plugin from Antigravity plugins directory
  agy-git-graph status [--dir <pluginsDir>]       Show installation status
  agy-git-graph standalone [--port <port>]        Run standalone preview HTTP server
  agy-git-graph --version                         Print version
  agy-git-graph --help                            Show this help
`);
}

function copyRuntimeFiles(targetDir) {
  const items = [
    ['plugin.json', false],
    ['mcp_config.json', false],
    ['README.md', false],
    ['LICENSE', false],
    ['assets', true],
    ['mcp', true],
    ['skills', true],
    ['sidecars/git_graph/sidecar.json', false],
    ['sidecars/git_graph/server.mjs', false],
    ['sidecars/git_graph/index.html', false],
    ['sidecars/git_graph/lib', true],
  ];

  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  for (const [rel, isDir] of items) {
    const src = join(PKG_ROOT, rel);
    const dest = join(targetDir, rel);
    if (!existsSync(src)) continue;
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest, { recursive: isDir });
  }
}

function cmdInstall(args) {
  const pluginsDir = resolvePluginsDir(args);
  const targetDir = join(pluginsDir, PLUGIN_NAME);

  if (pathKey(targetDir) === pathKey(PKG_ROOT)) {
    console.log(`agy-git-graph v${PKG_JSON.version} is already running from ${targetDir}.`);
    return;
  }

  copyRuntimeFiles(targetDir);
  console.log(`Installed agy-git-graph v${PKG_JSON.version} to:`);
  console.log(`  ${targetDir}`);
  console.log('');
  console.log('Next steps:');
  console.log('  1. Restart or reload Antigravity 2.0 to load the new sidecar panel.');
  console.log('  2. Ask Antigravity "打开 Git Graph" or enable it in Customizations.');
}

function cmdUninstall(args) {
  const pluginsDir = resolvePluginsDir(args);
  const targetDir = join(pluginsDir, PLUGIN_NAME);

  if (!existsSync(targetDir)) {
    console.log(`agy-git-graph is not installed at ${targetDir}.`);
    return;
  }
  if (pathKey(targetDir) === pathKey(PKG_ROOT)) {
    console.error(`Refusing to remove active package directory: ${targetDir}`);
    process.exitCode = 1;
    return;
  }

  rmSync(targetDir, { recursive: true, force: true });
  console.log(`Removed agy-git-graph from ${targetDir}.`);
}

function cmdStatus(args) {
  const pluginsDir = resolvePluginsDir(args);
  const targetDir = join(pluginsDir, PLUGIN_NAME);
  const manifestPath = join(targetDir, 'plugin.json');

  if (!existsSync(manifestPath)) {
    console.log(`Not installed (${targetDir})`);
    process.exitCode = 1;
    return;
  }

  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    console.log(`Installed: ${manifest.name || PLUGIN_NAME} v${manifest.version || 'unknown'}`);
    console.log(`Path: ${targetDir}`);
  } catch (err) {
    console.error(`Installed directory exists at ${targetDir}, but failed to read plugin.json: ${err.message}`);
    process.exitCode = 1;
  }
}

function cmdStandalone(args) {
  const port = getFlagValue(args, '--port');
  const serverPath = join(PKG_ROOT, 'sidecars', 'git_graph', 'server.mjs');
  const childArgs = [serverPath, '--standalone'];
  if (port) childArgs.push('--port', port);
  const child = spawn(process.execPath, childArgs, { stdio: 'inherit', windowsHide: false });
  child.on('exit', (code, signal) => {
    if (signal) process.exit(1);
    process.exit(code ?? 0);
  });
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h') || args[0] === 'help') {
  printHelp();
} else if (args.includes('--version') || args.includes('-v')) {
  console.log(PKG_JSON.version);
} else {
  const cmd = !args[0] || args[0].startsWith('-') ? 'install' : args[0];
  if (cmd === 'install') cmdInstall(args);
  else if (cmd === 'uninstall') cmdUninstall(args);
  else if (cmd === 'status') cmdStatus(args);
  else if (cmd === 'standalone') cmdStandalone(args);
  else {
    console.error(`Unknown command: ${cmd}`);
    printHelp();
    process.exitCode = 1;
  }
}
