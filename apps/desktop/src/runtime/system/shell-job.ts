// Windows shell ownership via the app's signed desktop broker, launched directly (never through its service).
// The broker's stdin is a lifetime pipe: the OS closes it if this runtime dies. The shell itself gets NUL.
// Owns: discovering the wrapper, negotiating its version and bounding pipe drain. Never: touches the installed broker service.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROLE = 'shell-job-v1';
const CAPABILITY = 'autark-shell-job-v1';
const BROKER = path.join('resources', 'broker', 'AutarkDesktopBroker.exe');

let packagedBroker: string | undefined;
const supported = new Map<string, boolean>();
const truncated = new WeakSet<object>();

/** A bounded drain is not a complete transcript: its final bytes may end inside a secret. */
export function jobOutputTruncated(child: object): boolean { return truncated.has(child); }

export function shellJobArgs(file: string, args: string[]): string[] {
  return [ROLE, file, ...args];
}

/** Launch the resolved Windows shell, never via the installed privileged service. No command retry. */
export function spawnWindowsShell(file: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv; signal: AbortSignal }): ChildProcess {
  const broker = shellJobBroker();
  const child = spawn(broker ?? file, broker ? shellJobArgs(file, args) : args, {
    cwd: options.cwd, env: options.env, windowsHide: true, detached: false,
    stdio: [broker ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  if (broker) drainJobOutput(child);
  const kill = () => {
    if (broker) { child.kill(); return; } // closing its job handle reaps all owned descendants
    // Compatibility for source runs / old resources. Never target a recycled root PID.
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    spawn(path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      .on('error', () => { child.kill(); });
  };
  options.signal.addEventListener('abort', kill, { once: true });
  const cleanup = () => options.signal.removeEventListener('abort', kill);
  child.once('close', cleanup);
  child.once('error', cleanup);
  if (options.signal.aborted) kill();
  return child;
}

/** Packaged runtime modules are in app.asar/app. Windows source builds opt in for tests. */
export function shellJobBroker(): string | undefined {
  packagedBroker ??= brokerPath(fileURLToPath(import.meta.url), process.env.AUTARK_SHELL_JOB_TEST === '1');
  return packagedBroker && hasShellJobRole(packagedBroker) ? packagedBroker : undefined;
}

export function brokerPath(moduleFile: string, testBuild: boolean): string {
  const asar = /^(.*?[\\/])app\.asar[\\/]/i.exec(moduleFile);
  if (asar) return path.join(asar[1]!, 'app.asar.unpacked', BROKER);
  return testBuild ? path.resolve(import.meta.dirname, '../../../', BROKER) : '';
}

/** Missing/older resource: leave shell.exec available, but don't retry a command once it may have started. */
function hasShellJobRole(file: string): boolean {
  if (!existsSync(file)) return false;
  if (!supported.has(file)) {
    const probe = spawnSync(file, [ROLE, '--capability'], {
      cwd: path.dirname(file), windowsHide: true, encoding: 'utf8', timeout: 3000, maxBuffer: 4096,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    supported.set(file, probe.status === 0 && probe.stdout?.trim() === CAPABILITY);
  }
  return supported.get(file) === true;
}

/**
 * Even a redirected Start-Process can inherit copies of the shell's pipes. Once the owning wrapper
 * exits, give the streams 1.5 s to deliver buffered output; then close our readers so Node emits
 * 'close' with the wrapper's exit code. Later output from deliberately detached work is not collected.
 */
export function drainJobOutput(child: ChildProcess): void {
  child.once('exit', () => {
    const drain = setTimeout(() => {
      if ((child.stdout && !child.stdout.readableEnded) || (child.stderr && !child.stderr.readableEnded)) truncated.add(child);
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, 1500);
    drain.unref?.();
    child.once('close', () => clearTimeout(drain));
  });
}
