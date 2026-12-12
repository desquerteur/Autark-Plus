// B-051 L2: things installed while the app runs are found without a restart – the finder's forced lookup
// on Windows also searches the machine + user PATH as the registry has it now (fresh-path.ts: two fixed
// `reg.exe query` calls, %VARS% expanded, undefined on any failure), and the standalone Codex installer's
// %LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe is a fixed candidate.
// Owns: nothing in production. Never runs reg.exe. Only the desktop configuration tests touch disk (isolated temp folders).

import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { defaultFinderEnv, ExecutableFinder, type FinderEnv, type FsLike } from '../../../src/runtime/accounts/executables.ts';
import { expandVars, freshPath, parseRegPath } from '../../../src/runtime/accounts/fresh-path.ts';
import type { CliResult } from '../../../src/runtime/accounts/cli.ts';
import { fakeSpawn, testSupervisor, tick } from '../engines/fakes.ts';

const HKCU = 'HKCU\\Environment';
const HKLM = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const ENV: NodeJS.ProcessEnv = { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\p', LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local', PATH: 'C:\\Windows\\system32' };
const answer = (key: string, value: string): CliResult => ({ code: 0, stdout: `\r\n${key.replace(/^HKCU/, 'HKEY_CURRENT_USER').replace(/^HKLM/, 'HKEY_LOCAL_MACHINE')}\r\n    Path    REG_EXPAND_SZ    ${value}\r\n\r\n`, stderr: '', timedOut: false });

test('reg output: the Path value is read; %VARS% expand from the env (any case), unknown ones stay', () => {
  assert.equal(parseRegPath(answer(HKCU, '%USERPROFILE%\\.local\\bin;C:\\Tools').stdout), '%USERPROFILE%\\.local\\bin;C:\\Tools');
  assert.equal(parseRegPath('    Path    REG_SZ    C:\\One\r\n'), 'C:\\One');
  assert.equal(parseRegPath('ERROR: The system was unable to find the specified registry key or value.'), undefined);
  assert.equal(expandVars('%userprofile%\\bin;%SystemRoot%\\x;%NOPE%\\y', ENV), 'C:\\Users\\p\\bin;C:\\Windows\\x;%NOPE%\\y');
});

test('freshPath: machine then user PATH, expanded; not Windows, a timeout or an error → undefined', async () => {
  const asked: string[][] = [];
  const run = async (args: string[]) => { asked.push(args); return args[1] === HKLM ? answer(HKLM, '%SystemRoot%\\system32;C:\\Program Files\\nodejs\\') : answer(HKCU, '%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin'); };
  assert.equal(await freshPath({ platform: 'win32', env: ENV, run })(), 'C:\\Windows\\system32;C:\\Program Files\\nodejs\\;C:\\Users\\p\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin');
  assert.deepEqual(asked.sort(), [['query', HKCU, '/v', 'Path'], ['query', HKLM, '/v', 'Path']].sort(), 'two fixed queries');

  let ran = false;
  assert.equal(await freshPath({ platform: 'linux', env: ENV, run: async () => { ran = true; return answer(HKCU, 'x'); } })(), undefined);
  assert.equal(ran, false, 'nothing runs outside Windows');
  assert.equal(await freshPath({ platform: 'win32', env: ENV, run: async (args) => (args[1] === HKCU ? { code: null, stdout: '', stderr: '', timedOut: true } : answer(HKLM, 'C:\\x')) })(), undefined);
  assert.equal(await freshPath({ platform: 'win32', env: ENV, run: async () => { throw new Error('spawn failed'); } })(), undefined);
  // A user without an own Path value: the machine part alone.
  assert.equal(await freshPath({ platform: 'win32', env: ENV, run: async (args) => (args[1] === HKCU ? { code: 1, stdout: '', stderr: 'ERROR', timedOut: false } : answer(HKLM, 'C:\\x')) })(), 'C:\\x');
});

test('review B-051: relative, unexpanded and network entries never reach the finder (they would resolve against the process cwd)', async () => {
  const run = async (args: string[]) => (args[1] === HKLM
    ? answer(HKLM, 'C:\\Tools;.;bin;C:relative;%NEWVAR%\\bin;\\\\server\\share\\bin;;"C:\\Program Files\\nodejs"')
    : answer(HKCU, '..\\up;%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin;D:/Portable/node'));
  assert.equal(await freshPath({ platform: 'win32', env: ENV, run })(), 'C:\\Tools;C:\\Program Files\\nodejs;C:\\Users\\p\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin;D:/Portable/node');
  assert.equal(await freshPath({ platform: 'win32', env: ENV, run: async () => answer(HKCU, '.;bin;%NEWVAR%') })(), undefined, 'nothing usable: unknown');
});

test('freshPath through the supervisor: System32\\reg.exe with constant arguments, stopped after its time limit', async () => {
  const { spawn, calls } = fakeSpawn((call) => {
    if (call.args[1] === HKCU) return; // hangs
    setImmediate(() => { call.child.stdout.write(answer(HKLM, 'C:\\x').stdout); setImmediate(() => call.child.exit(0)); });
  });
  const read = freshPath({ platform: 'win32', env: ENV, supervisor: testSupervisor(spawn), timeoutMs: 30 });
  assert.equal(await read(), undefined, 'the user query timed out');
  assert.deepEqual(calls.map((call) => call.command), ['C:\\Windows\\System32\\reg.exe', 'C:\\Windows\\System32\\reg.exe']);
  assert.ok(calls.every((call) => call.args.length === 4 && call.args[0] === 'query' && call.args[2] === '/v' && call.args[3] === 'Path'));
  await tick();
  assert.ok(calls.every((call) => call.child.killed || call.child.exitCode === 0), 'no reg.exe left running');
});

/** A fake disk: files and their text; directories are implied by the files below them. */
function disk(files: Record<string, string>): FsLike {
  const lower = new Map(Object.keys(files).map((file) => [file.toLowerCase(), file]));
  const isDir = (p: string) => [...lower.keys()].some((file) => file.startsWith(`${p.toLowerCase()}\\`));
  return {
    stat: async (p) => { if (!lower.has(p.toLowerCase()) && !isDir(p)) throw new Error('ENOENT'); return { isFile: () => lower.has(p.toLowerCase()), isDirectory: () => isDir(p) }; },
    access: async (p) => { if (!lower.has(p.toLowerCase())) throw new Error('ENOENT'); },
    readdir: async (p) => {
      const prefix = `${p.toLowerCase()}\\`;
      const names = new Set([...lower.values()].filter((file) => file.toLowerCase().startsWith(prefix)).map((file) => file.slice(prefix.length).split('\\')[0]));
      return [...names].map((name) => ({ name, isFile: () => lower.has(`${prefix}${name.toLowerCase()}`), isDirectory: () => !lower.has(`${prefix}${name.toLowerCase()}`) }));
    },
    readFile: async (p) => { const file = lower.get(p.toLowerCase()); if (!file) throw new Error('ENOENT'); return files[file]; },
  };
}

function finderOn(files: Record<string, string>, fresh?: string) {
  const reads: number[] = [];
  const env: FinderEnv = {
    platform: 'win32', env: ENV, home: 'C:\\Users\\p', fs: disk(files),
    freshPath: async () => { reads.push(1); return fresh; },
  };
  return { finder: new ExecutableFinder(env), reads };
}

async function desktopConfig(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'autark-codex-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'codex-exe.txt');
  const exe = 'D:\\Official Tools\\codex.exe';
  const helper = 'D:\\Official Tools\\codex-code-mode-host.exe';
  const old = 'C:\\Users\\p\\AppData\\Local\\OpenAI\\Codex\\bin\\hash';
  const files = {
    [exe]: '', [helper]: '', [old + '\\codex.exe']: '', [old + '\\codex-code-mode-host.exe']: '',
    [ENV.PATH + '\\node.exe']: '', '/usr/bin/codex': '',
  };
  const launch = (overrides: Partial<FinderEnv> = {}) => new ExecutableFinder({
    ...defaultFinderEnv(dir), platform: 'win32', home: 'C:\\Users\\p', env: ENV, fs: disk(files), ...overrides,
  });
  return { file, exe, helper, old: old + '\\codex.exe', launch, files };
}

test('Windows desktop: new runtimes read the same persisted path without an env override; removal restores discovery', async (t) => {
  const { file, exe, old, launch } = await desktopConfig(t);
  assert.equal((await launch().find('codex'))?.command, old);
  await writeFile(file, '\uFEFF' + exe + '\r\n');
  const expected = { command: exe, path: exe, prefixArgs: [], source: 'codex-exe.txt' };
  const running = launch();
  assert.deepEqual(await running.find('codex'), expected);
  assert.deepEqual(await launch().find('codex', { force: true }), expected);
  await rm(file);
  running.clear();
  assert.deepEqual(await running.find('codex', { force: true }), expected, 'no mid-session downgrade');
  assert.equal((await launch().find('codex'))?.command, old);
});

test('Windows desktop: bad config and missing bundle files never fall through to a usable cache', async (t) => {
  const { file, exe, helper, launch, files } = await desktopConfig(t);
  for (const value of ['', ' ', 'codex.exe', exe + '\n' + exe, exe + ' --version', 'D:\\other.exe']) {
    await writeFile(file, value);
    await assert.rejects(launch().find('codex'), /codex-exe\.txt.*fully qualified/);
  }
  await writeFile(file, exe);
  for (const missing of [exe, helper]) {
    const fs = disk(files);
    const access = fs.access;
    fs.access = async (p, mode) => { if (p === missing) throw new Error('EACCES'); await access(p, mode); };
    await assert.rejects(launch({ fs }).find('codex', { force: true }), (e: Error) =>
      e.message.includes('codex-exe.txt') && e.message.includes(missing));
  }
  await rm(file);
  await writeFile(file, Buffer.from([0xff, 0xfe, 0x41]));
  await assert.rejects(launch().find('codex'), /codex-exe\.txt.*read/i);
  await rm(file);
  await mkdir(file);
  await assert.rejects(launch().find('codex'), /codex-exe\.txt.*read/i);
});

test('Windows desktop: env wins even when invalid; other CLIs and platforms ignore the file', async (t) => {
  const { file, exe, launch } = await desktopConfig(t);
  await writeFile(file, exe);
  await assert.rejects(launch({ env: { ...ENV, AUTARK_CODEX_EXE: '' } }).find('codex'), /AUTARK_CODEX_EXE/);
  await writeFile(file, '');
  assert.equal((await launch({ env: { ...ENV, AUTARK_CODEX_EXE: exe } }).find('codex'))?.source, 'AUTARK_CODEX_EXE');
  assert.equal((await launch().find('node'))?.command, ENV.PATH + '\\node.exe');
  assert.equal((await launch({ platform: 'linux', env: { PATH: '/usr/bin' } }).find('codex'))?.command, '/usr/bin/codex');
});

test('AUTARK_CODEX_EXE wins over a cached usable desktop copy and PATH, including forced lookups', async () => {
  const cached = String.raw`${ENV.LOCALAPPDATA}\OpenAI\Codex\bin\22cfb1d302613eae`;
  const files = {
    [`${cached}\\codex.exe`]: '', [`${cached}\\codex-code-mode-host.exe`]: '',
    [`${ENV.PATH}\\codex.exe`]: '',
  };
  for (const dir of [String.raw`D:\Official Tools\Codex`, String.raw`\\server\shared tools\Codex`]) {
    const exe = `${dir}\\codex.exe`;
    const env = { ...ENV };
    const fs = disk({ ...files, [exe]: '', [`${dir}\\codex-code-mode-host.exe`]: '' });
    let reads = 0;
    const finder = new ExecutableFinder({ platform: 'win32', env, home: 'C:\\Users\\p', fs, freshPath: async () => { reads++; return ENV.PATH; } });
    const original = `${cached}\\codex.exe`;
    assert.deepEqual(await finder.find('codex'), { command: original, prefixArgs: [], path: original });
    env.AUTARK_CODEX_EXE = exe;
    const expected = { command: exe, prefixArgs: [], path: exe, source: 'AUTARK_CODEX_EXE' };
    assert.deepEqual(await finder.find('codex'), expected);
    assert.deepEqual(await finder.find('codex', { force: true }), expected);
    assert.equal(reads, 0);
  }
});

test('AUTARK_CODEX_EXE rejects empty, relative, device, malformed UNC and wrong executable paths before disk access', async () => {
  const fs = disk({ [`${ENV.PATH}\\codex.exe`]: '' });
  let probes = 0;
  const stat = fs.stat;
  fs.stat = async (p) => { probes++; return stat(p); };
  for (const value of [
    '', '   ', 'codex.exe', 'bin\\codex.exe', 'C:codex.exe', '\\bin\\codex.exe', '/bin/codex.exe',
    String.raw`\\?\C:\bin\codex.exe`, String.raw`\\.\C:\bin\codex.exe`, '//?/UNC/server/share/codex.exe',
    String.raw`\\server\codex.exe`, String.raw`\\server\\codex.exe`, String.raw`\\\share\codex.exe`,
    'C:\\bin\\other.exe', 'C:\\bin\\codex.cmd', 'C:\\bin\\codex.exe --version',
  ]) {
    const finder = new ExecutableFinder({ platform: 'win32', env: { ...ENV, AUTARK_CODEX_EXE: value }, home: 'C:\\Users\\p', fs });
    await assert.rejects(finder.find('codex'), /AUTARK_CODEX_EXE.*fully qualified.*codex\.exe/, value);
  }
  assert.equal(probes, 0);
});

test('AUTARK_CODEX_EXE requires both accessible files even with a working PATH fallback', async () => {
  const exe = 'D:\\Tools\\codex.exe';
  const helper = 'D:\\Tools\\codex-code-mode-host.exe';
  const env = { ...ENV, AUTARK_CODEX_EXE: exe };
  for (const file of [exe, helper]) {
    for (const failure of ['missing', 'directory', 'denied']) {
      const files: Record<string, string> = { [`${ENV.PATH}\\codex.exe`]: '', [exe]: '', [helper]: '' };
      if (failure !== 'denied') delete files[file];
      if (failure === 'directory') files[`${file}\\child`] = '';
      const fs = disk(files);
      const access = fs.access;
      fs.access = async (p, mode) => { if (p === file && failure === 'denied') throw new Error('EACCES'); await access(p, mode); };
      const finder = new ExecutableFinder({ platform: 'win32', env, home: 'C:\\Users\\p', fs });
      await assert.rejects(finder.find('codex'), (error: Error) => error.message.includes('AUTARK_CODEX_EXE') && error.message.includes(file), failure);
    }
  }
});

test('AUTARK_CODEX_EXE is ignored outside Windows and for other CLIs, and ordinary discovery errors still return null', async () => {
  const linux = new ExecutableFinder({ platform: 'linux', env: { PATH: '/usr/bin', AUTARK_CODEX_EXE: '' }, home: '/home/p', fs: disk({ '/usr/bin/codex': '' }) });
  assert.deepEqual(await linux.find('codex'), { command: '/usr/bin/codex', prefixArgs: [], path: '/usr/bin/codex' });
  const node = `${ENV.PATH}\\node.exe`;
  const win = new ExecutableFinder({ platform: 'win32', env: { ...ENV, AUTARK_CODEX_EXE: '' }, home: 'C:\\Users\\p', fs: disk({ [node]: '' }) });
  assert.equal((await win.find('node'))?.command, node);
  const fs = disk({});
  fs.readdir = () => { throw new Error('unexpected discovery failure'); };
  const ordinary = new ExecutableFinder({ platform: 'win32', env: ENV, home: 'C:\\Users\\p', fs });
  assert.equal(await ordinary.find('codex'), null);
});

test('the standalone Codex installer\'s place is a fixed candidate (found without any PATH change)', async () => {
  const exe = 'C:\\Users\\p\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe';
  const { finder, reads } = finderOn({ [exe]: '' });
  assert.deepEqual(await finder.find('codex'), { command: exe, prefixArgs: [], path: exe });
  assert.equal(reads.length, 0, 'a normal lookup never reads the registry');
});

test('the Codex desktop app: the hashed folder with the code-mode helper wins over an old codex.exe left alone after an update', async () => {
  const bin = 'C:\\Users\\p\\AppData\\Local\\OpenAI\\Codex\\bin';
  const old = `${bin}\\0ab0e7a8f3779036\\codex.exe`;
  const usable = `${bin}\\22cfb1d302613eae\\codex.exe`;
  const { finder } = finderOn({ [old]: '', [`${bin}\\57159798136552f4\\rg.exe`]: '', [usable]: '', [`${bin}\\22cfb1d302613eae\\codex-code-mode-host.exe`]: '' });
  assert.equal((await finder.find('codex'))?.command, usable);
  assert.equal((await finderOn({ [old]: '' }).finder.find('codex'))?.command, old, 'no folder has the helper: still the one there is');
});

test('a codex.exe left alone after an update comes after every other install; the standalone installer\'s after a folder with the helper', async () => {
  const bin = 'C:\\Users\\p\\AppData\\Local\\OpenAI\\Codex\\bin';
  const old = `${bin}\\0ab0e7a8f3779036\\codex.exe`;
  const usable = `${bin}\\22cfb1d302613eae\\codex.exe`;
  const standalone = 'C:\\Users\\p\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe';
  const home = 'C:\\Users\\p\\.local\\bin\\codex.exe';
  assert.equal((await finderOn({ [old]: '', [standalone]: '' }).finder.find('codex'))?.command, standalone);
  assert.equal((await finderOn({ [old]: '', [home]: '' }).finder.find('codex'))?.command, home);
  assert.equal((await finderOn({ [old]: '', [standalone]: '', [usable]: '', [`${bin}\\22cfb1d302613eae\\codex-code-mode-host.exe`]: '' }).finder.find('codex'))?.command, usable);
});

test('a forced lookup sees the Codex update that came after the first lookup; a normal one keeps its cache', async () => {
  const bin = 'C:\\Users\\p\\AppData\\Local\\OpenAI\\Codex\\bin';
  const old = `${bin}\\0ab0e7a8f3779036\\codex.exe`;
  const fresh = `${bin}\\22cfb1d302613eae\\codex.exe`;
  const before = disk({ [old]: '' });
  const after = disk({ [old]: '', [fresh]: '', [`${bin}\\22cfb1d302613eae\\codex-code-mode-host.exe`]: '' });
  const fs: FsLike = { stat: (p) => now.stat(p), access: (p, mode) => now.access(p, mode), readdir: (p) => now.readdir(p), readFile: (p) => now.readFile(p) };
  let now = before;
  const finder = new ExecutableFinder({ platform: 'win32', env: ENV, home: 'C:\\Users\\p', fs });
  assert.equal((await finder.find('codex'))?.command, old);
  now = after;
  assert.equal((await finder.find('codex'))?.command, old, 'the process keeps what it found');
  assert.equal((await finder.find('codex', { force: true }))?.command, fresh);
});

test('a forced lookup also searches the PATH as Windows has it now; a normal one only the start PATH (cached)', async () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const npmShim = 'C:\\Program Files\\nodejs\\npm.cmd';
  const { finder, reads } = finderOn({ [node]: '', [npmShim]: '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\npm\\bin\\npm-cli.js" %*\r\n', 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js': '' }, 'C:\\Windows\\system32;C:\\Program Files\\nodejs\\');
  assert.equal(await finder.find('node'), null, 'installed after the start: not on the start PATH');
  assert.equal(reads.length, 0);
  assert.deepEqual(await finder.find('node', { force: true }), { command: node, prefixArgs: [], path: node });
  assert.equal(reads.length, 1);
  assert.deepEqual(await finder.find('node'), { command: node, prefixArgs: [], path: node }, 'the forced result is cached');
  // npm's shim runs its script with the Node.js found the same way.
  const npm = await finder.find('npm', { force: true });
  assert.deepEqual(npm, { command: node, prefixArgs: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js'], path: npmShim });
});

test('a forced lookup on another platform or without a reader works as before', async () => {
  const exe = 'C:\\Tools\\codex.exe';
  const unreadable = finderOn({ [exe]: '' }, undefined);
  assert.equal(await unreadable.finder.find('codex', { force: true }), null, 'unknown fresh PATH: only the start PATH');
  const posix = new ExecutableFinder({ platform: 'linux', env: { PATH: '/usr/bin' }, home: '/home/p', fs: disk({}), freshPath: async () => { throw new Error('never on linux'); } });
  assert.equal(await posix.find('codex', { force: true }), null);
});
