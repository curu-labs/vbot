#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = resolve(root, 'crates/vcoder-desktop');
const pnpm = process.env.npm_execpath ? process.execPath : 'pnpm';
const pnpmPrefix = process.env.npm_execpath ? [process.env.npm_execpath] : [];
const [mode, ...rawArgs] = process.argv.slice(2);
const args = rawArgs.filter((arg) => arg !== '--');

function run(command, argv, cwd = root) {
  execFileSync(command, command === pnpm ? [...pnpmPrefix, ...argv] : argv, { cwd, stdio: 'inherit' });
}

try {
  if (!['build', 'start', 'dev'].includes(mode)) throw new Error('Expected build, start, or dev');
  run(pnpm, ['run', 'build']);
  if (mode === 'build') {
    run(pnpm, ['exec', 'tauri', 'build', '--features', 'tauri-shell,custom-protocol', '--no-bundle', ...args, '--', '--locked'], desktop);
  } else if (mode === 'start') {
    run('cargo', ['build', '--locked', '--manifest-path', 'crates/Cargo.toml', '-p', 'vcoder-desktop', '--features', 'tauri-shell']);
    const executable = resolve(root, 'crates/target/debug', process.platform === 'win32' ? 'vcoder-desktop.exe' : 'vcoder-desktop');
    const startArgs = args.includes('--web-dist') ? args : ['--web-dist', resolve(root, 'apps/desktop-web/dist'), ...args];
    run(executable, startArgs);
  } else {
    const watcher = spawn(pnpm, [...pnpmPrefix, '-C', 'apps/desktop-web', 'exec', 'vite', 'build', '--watch', '--emptyOutDir', 'false'], { cwd: root, stdio: 'inherit' });
    const appArgs = args.includes('--web-dist') ? args : ['--web-dist', resolve(root, 'apps/desktop-web/dist'), ...args];
    const app = spawn(pnpm, [...pnpmPrefix, 'exec', 'tauri', 'dev', '--features', 'tauri-shell', '--no-dev-server', '--', '--locked', '--', ...appArgs], { cwd: desktop, stdio: 'inherit' });
    const stop = () => { watcher.kill(); app.kill(); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    app.on('error', (error) => { console.error(error.message); stop(); process.exitCode = 1; });
    app.on('exit', (code) => { watcher.kill(); process.exitCode = code ?? 1; });
    watcher.on('error', (error) => { console.error(error.message); stop(); process.exitCode = 1; });
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
