// Finds the official CLIs (codex, claude, gemini, copilot, kimi …) on this PC.
// B-051 L2: a forced lookup (`find(id, { force: true })`, e.g. before and after an install) on Windows
// also searches the PATH as Windows has it now (FinderEnv.freshPath – fresh-path.ts, wired by
// defaultFinderEnv), so Node.js or a CLI installed while the app runs is found without a restart; the
// standalone Codex installer's %LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe is a fixed candidate.
// Owns: candidate paths (ported from legacy accounts.cjs findExecutable), Windows npm `.cmd` shim
// resolution to the real `.exe`/script, and a cache so discovery runs once per process.
// Never: executes anything itself (the fresh PATH comes from the injected reader) or reads files other
// than a .cmd shim and the optional desktop Codex path file.

import { promises as fsp, constants as fsConstants } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { freshPath } from './fresh-path.ts';

export type CliId = 'codex' | 'claude' | 'gemini' | 'copilot' | 'kimi' | 'grok' | 'tailscale' | 'npm' | 'node';

/** How to start a CLI: `command` plus fixed leading args (e.g. node + script for js shims). */
export interface Executable {
  command: string;
  prefixArgs: string[];
  path: string; // the file that was found (shim or binary)
  source?: 'AUTARK_CODEX_EXE' | 'codex-exe.txt'; // The operator maintains this bundle.
}

export interface FsLike {
  stat(p: string): Promise<{ isFile(): boolean; isDirectory(): boolean; mtimeMs?: number }>;
  access(p: string, mode: number): Promise<void>;
  readdir(p: string): Promise<Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>>;
  readFile(p: string): Promise<string>;
}

export interface FinderEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  fs: FsLike;
  /** Desktop only. Undefined result means no file; a broken selection must reject. */
  readCodexPath?: () => Promise<string | undefined>;
  /** Windows: the machine + current user PATH as the registry has it now (forced lookups only); undefined = unknown. */
  freshPath?: () => Promise<string | undefined>;
}

/** What Codex's code mode runs scripts in (every tool call of an agent), beside its codex.exe. */
const CODEX_HELPER = 'codex-code-mode-host.exe';

// Shared across this Windows user's desktop companies, outside the installation and account homes.
// Only a missing entry means no selection. Do not treat a broken link or read failure as absence.
async function readCodexPath(dir: string): Promise<string | undefined> {
  const file = path.join(dir, 'codex-exe.txt');
  try {
    const stat = await fsp.lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stat) return undefined;
    if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('Expected a small regular file');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await fsp.readFile(file));
    return text.replace(/\r?\n$/, '');
  } catch {
    throw new CodexOverrideError('codex-exe.txt could not be read. Restore a regular UTF-8 file in the Autark Companies folder or remove it and restart Autark.');
  }
}

export function defaultFinderEnv(companiesDir?: string): FinderEnv {
  return {
    platform: process.platform,
    env: process.env,
    home: os.homedir(),
    ...(companiesDir ? { readCodexPath: () => readCodexPath(companiesDir) } : {}),
    freshPath: freshPath(), // a private supervisor until composition hands its own (fresh-path.ts)
    fs: {
      stat: (p) => fsp.stat(p),
      access: (p, mode) => fsp.access(p, mode),
      readdir: (p) => fsp.readdir(p, { withFileTypes: true }),
      readFile: (p) => fsp.readFile(p, 'utf8'),
    },
  };
}

export class CodexOverrideError extends Error {}

export function codexStartupMessage(error: unknown): string {
  return error instanceof CodexOverrideError ? error.message : 'Codex is not installed or could not start.';
}

export class ExecutableFinder {
  private readonly cache = new Map<CliId, Promise<Executable | null>>();
  private readonly deps: FinderEnv;
  private persistedCodex?: Promise<string | undefined>;

  constructor(deps: FinderEnv = defaultFinderEnv()) {
    this.deps = deps;
  }

  async find(id: CliId, options: { force?: boolean } = {}): Promise<Executable | null> {
    if (id === 'codex' && this.deps.platform === 'win32') {
      const override = this.deps.env.AUTARK_CODEX_EXE;
      // Explicit configuration errors must reach the caller, even with a cached alternative.
      if (override !== undefined) return this.explicitCodex(override, 'AUTARK_CODEX_EXE');
      // Snapshot once per runtime, even across forced rescans. Validate the pair on every lookup.
      if (this.deps.readCodexPath) {
        const saved = await (this.persistedCodex ??= this.deps.readCodexPath());
        if (saved !== undefined) return this.explicitCodex(saved, 'codex-exe.txt');
      }
    }
    if (options.force) this.cache.delete(id);
    let found = this.cache.get(id);
    if (!found) {
      found = this.locate(id, options.force === true).catch(() => null);
      this.cache.set(id, found);
    }
    return found;
  }

  /** Forget automatic discovery results (after an install), not the desktop selection. */
  clear(): void {
    this.cache.clear();
  }

  private async explicitCodex(exe: string, source: NonNullable<Executable['source']>): Promise<Executable> {
    const reset = source === 'codex-exe.txt' ? 'remove codex-exe.txt from the Autark Companies folder' : 'unset AUTARK_CODEX_EXE';
    // win32.isAbsolute also accepts current-drive roots and device paths.
    const parts = exe.split(/[\\/]/);
    const unc = parts[0] === '' && parts[1] === '';
    const rooted = unc ? parts.length >= 5 : /^[a-z]:$/i.test(parts[0] ?? '');
    const names = parts.slice(unc ? 2 : 1);
    if (!rooted || names.at(-1)?.toLowerCase() !== 'codex.exe' ||
        names.some((name) => !name || /[<>:"|?*\x00-\x1f]|[. ]$/.test(name))) {
      throw new CodexOverrideError(`Set ${source} to a fully qualified drive or UNC path to codex.exe, or ${reset} and restart Autark.`);
    }
    const { fs } = this.deps;
    for (const file of [exe, path.win32.join(path.win32.dirname(exe), CODEX_HELPER)]) {
      try {
        if (!(await fs.stat(file)).isFile()) throw new Error('Expected a file');
        await fs.access(file, fsConstants.R_OK);
      } catch {
        throw new CodexOverrideError(`${source} requires an accessible file at "${file}". Restore the matching official Codex bundle or ${reset} and restart Autark.`);
      }
    }
    return { command: exe, prefixArgs: [], path: exe, source };
  }

  private async locate(id: CliId, force: boolean): Promise<Executable | null> {
    const { platform, env, home, fs } = this.deps;
    const win = platform === 'win32';
    const join = win ? path.win32.join : path.posix.join;
    const names = win ? [`${id}.exe`, `${id}.cmd`] : [id];
    const candidates: string[] = [];
    const dirs: string[] = [];
    if (win && id === 'claude' && env.APPDATA) candidates.push(join(env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
    dirs.push(join(home, '.local', 'bin'), join(home, 'bin'));
    const last: string[] = [];
    if (win && id === 'codex' && env.LOCALAPPDATA) {
      // B-051 L1: the official standalone installer's place (install.ts) and the Codex desktop app's CLI in a hashed sub-folder.
      const standalone = join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe');
      const app: string[] = [];
      await this.scan(join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin'), 'codex.exe', app, 0);
      const { usable, lone } = await this.byCodexHelper(app);
      candidates.push(...usable, standalone);
      last.push(...lone);
    }
    if (id === 'grok') {
      // #28: Grok Build's native binary – where its official installer (x.ai/cli/install.ps1 / install.sh) and the npm
      // package's postinstall put it. The npm shim's target is a Node script without extension (bin/grok), which a
      // `.cmd` shim cannot be resolved to, and it would copy the 180 MB binary into every account's GROK_HOME.
      const exe = win ? 'grok.exe' : 'grok';
      if (env.GROK_HOME) candidates.push(join(env.GROK_HOME, 'bin', exe));
      candidates.push(join(home, '.grok', 'bin', exe));
    }
    if (win && id === 'tailscale') candidates.push(join(env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe'));
    if (win && env.APPDATA) dirs.push(join(env.APPDATA, 'npm'));
    const delimiter = win ? ';' : ':';
    for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) dirs.push(dir);
    if (win && force && this.deps.freshPath) {
      // B-051 L2: what was added to the user or machine PATH since this process started (an install meanwhile).
      const fresh = await this.deps.freshPath().catch(() => undefined);
      const known = new Set(dirs.map((dir) => dir.toLowerCase()));
      for (const dir of (fresh ?? '').split(';').map((part) => part.trim()).filter(Boolean)) if (!known.has(dir.toLowerCase())) { known.add(dir.toLowerCase()); dirs.push(dir); }
    }
    if (!win) dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
    for (const dir of dirs) for (const name of names) candidates.push(join(dir, name));
    candidates.push(...last);
    for (const candidate of candidates) {
      try {
        if (!(await fs.stat(candidate)).isFile()) continue;
        await fs.access(candidate, win ? fsConstants.F_OK : fsConstants.X_OK);
      } catch { continue; }
      if (win && candidate.toLowerCase().endsWith('.cmd')) {
        const resolved = await this.resolveShim(candidate, force);
        if (resolved) return resolved;
        // npm's own shim is not a simple cmd-shim; callers run it via `cmd /c` with constant args only.
        if (id === 'npm') return { command: candidate, prefixArgs: [], path: candidate };
        continue; // never run other .cmd files through a shell (argument quoting is unsafe)
      }
      return { command: candidate, prefixArgs: [], path: candidate };
    }
    return null;
  }

  /**
   * An update of the Codex desktop app leaves the old hashed folder behind with a codex.exe alone, and every tool call
   * of that one fails ("failed to spawn code-mode host"). The folders with the helper beside it come first, newest first;
   * a codex.exe alone comes after every other install on this PC (still better than none: engines/code-mode.ts says what is wrong).
   */
  private async byCodexHelper(found: string[]): Promise<{ usable: string[]; lone: string[] }> {
    const rated = await Promise.all(found.map(async (exe) => ({
      exe,
      helper: await this.deps.fs.stat(path.win32.join(path.win32.dirname(exe), CODEX_HELPER)).then((s) => s.isFile(), () => false),
      time: await this.deps.fs.stat(exe).then((s) => s.mtimeMs ?? 0, () => 0),
    })));
    rated.sort((a, b) => b.time - a.time);
    return { usable: rated.filter((one) => one.helper).map((one) => one.exe), lone: rated.filter((one) => !one.helper).map((one) => one.exe) };
  }

  private async scan(dir: string, file: string, out: string[], depth: number): Promise<void> {
    const entries = await this.deps.fs.readdir(dir).catch(() => []);
    for (const entry of entries) {
      const full = path.win32.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === file) out.push(full);
      else if (entry.isDirectory() && depth < 4) await this.scan(full, file, out, depth + 1);
    }
  }

  /**
   * npm cmd-shims look like `"%dp0%\node_modules\pkg\bin\tool.exe"   %*` or
   * `"%_prog%"  "%dp0%\node_modules\pkg\cli.js" %*`. Resolve to the target so we can spawn it
   * directly with an argument array (Node refuses to spawn .cmd without a shell).
   */
  private async resolveShim(shim: string, force: boolean): Promise<Executable | null> {
    let text: string;
    try { text = (await this.deps.fs.readFile(shim)).slice(0, 4096); } catch { return null; }
    const dir = path.win32.dirname(shim);
    const targets = [...text.matchAll(/"%~?dp0%?\\([^"]+)"/gi)].map((m) => path.win32.join(dir, m[1]));
    for (const target of targets) {
      try { if (!(await this.deps.fs.stat(target)).isFile()) continue; } catch { continue; }
      const lower = target.toLowerCase();
      if (lower.endsWith('.exe')) return { command: target, prefixArgs: [], path: shim };
      if (lower.endsWith('.js') || lower.endsWith('.cjs') || lower.endsWith('.mjs')) {
        const node = await this.find('node', { force }); // a forced lookup finds a Node.js installed meanwhile too
        if (node) return { command: node.command, prefixArgs: [...node.prefixArgs, target], path: shim };
      }
    }
    return null;
  }
}
