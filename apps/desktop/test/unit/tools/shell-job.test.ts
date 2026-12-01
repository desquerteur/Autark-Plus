// Windows integration: real descendants, no elevation, no unrelated PID is ever terminated by the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { shellJobBroker, brokerPath, spawnWindowsShell, drainJobOutput, jobOutputTruncated } from '../../../src/runtime/system/shell-job.ts';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { defaultShell, type ShellSpawn } from '../../../src/runtime/tools/builtin/files.ts';
import { runCommand } from '../../../src/runtime/tools/builtin/command.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';

test('broker discovery uses the app resource, not an installed service or cwd', () => {
  const base = path.resolve('parent with spaces', 'resources');
  assert.equal(brokerPath(path.join(base, 'app.asar', 'app', 'runtime.mjs'), false),
    path.join(base, 'app.asar.unpacked', 'resources', 'broker', 'AutarkDesktopBroker.exe'));
  assert.equal(brokerPath(path.join(base, 'src', 'runtime.mjs'), false), '');
});

test('inherited output readers are bounded and marked incomplete, never safe-to-release', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() }) as unknown as ChildProcess;
  drainJobOutput(child);
  child.emit('exit', 0);
  t.mock.timers.tick(1499);
  assert.equal(child.stdout!.destroyed, false);
  assert.equal(jobOutputTruncated(child), false);
  t.mock.timers.tick(1);
  assert.equal(child.stdout!.destroyed, true);
  assert.equal(child.stderr!.destroyed, true);
  assert.equal(jobOutputTruncated(child), true);
});

test('ordinary close cancels the drain timer and keeps the transcript complete', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() }) as unknown as ChildProcess;
  drainJobOutput(child);
  child.emit('exit', 0);
  child.emit('close', 0);
  t.mock.timers.tick(1500);
  assert.equal(jobOutputTruncated(child), false);
  assert.equal(child.stdout!.destroyed, false);
});

const WIN = { skip: process.platform !== 'win32' || process.env.AUTARK_SHELL_JOB_TEST !== '1', timeout: 30_000 };
const quote = (text: string) => "'" + text.replaceAll("'", "''") + "'";
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw e;
  }
};

async function until<T>(check: () => T | undefined, problem: string): Promise<T> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const result = check();
    if (result !== undefined) return result;
    assert.ok(Date.now() < deadline, problem);
    await wait(30);
  }
}

for (const end of ['timeout', 'cancel', 'control EOF'] as const) {
  test(`a Windows Job reaps root, child and grandchild on ${end}`, WIN, async (t) => {
    assert.ok(shellJobBroker(), 'CI must exercise the compiled job wrapper, not the compatibility fallback');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'autark-shell job-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const ready = path.join(dir, 'ready.json');
    const script = path.join(dir, 'tree.cjs');
    writeFileSync(script, `
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const [role, ready, parent, root] = process.argv.slice(2);
      const start = (role, parent) => spawn(process.execPath, [__filename, role, ready, parent, root],
        { stdio: 'inherit', windowsHide: true, detached: true });
      if (role === 'root') {
        start('child', 0).unref();
        setTimeout(() => {}, 25_000);
      } else if (role === 'child') {
        start('leaf', process.pid);
        setTimeout(() => {}, 25_000);
      } else {
        fs.writeFileSync(ready, JSON.stringify([Number(root), Number(parent), process.pid]));
        process.stdout.write('tree ready\\n');
        setTimeout(() => {}, 25_000);
      }
    `);
    const command = `& ${quote(process.execPath)} ${quote(script)} root ${quote(ready)} 0 $PID; exit 17`;
    const readTree = (): number[] | undefined => {
      try {
        const pids: number[] = JSON.parse(readFileSync(ready, 'utf8'));
        assert.equal(new Set(pids).size, 3);
        assert.ok(pids.every((pid) => Number.isSafeInteger(pid) && pid > 0));
        return pids;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return undefined;
        throw error;
      }
    };
    const control = new AbortController();
    t.after(() => control.abort());
    // Concurrent control shell must survive cleanup of the tested tree.
    const neighbor = defaultShell("'neighbor'; Start-Sleep -Seconds 25", { cwd: dir, signal: control.signal });
    const neighborReady = once(neighbor.stdout!, 'data');

    if (end === 'timeout') {
      const limit = new AbortController();
      t.after(() => limit.abort());
      const ctx = {
        signal: limit.signal, status() {},
        services: {
          secrets: { redact: (text: string) => text },
          runs: { item() {} },
          subconscious: { toolTimeout: async () => {
            const pids = readTree();
            return pids?.every(alive)
              ? { action: 'abort', reason: 'Tree is running' }
              : { action: 'wait', seconds: 1, reason: 'Wait for the fixture to start' };
          } },
        },
      } as unknown as ToolContext;
      let close: Promise<unknown[]> | undefined;
      const shell: ShellSpawn = (cmd, opts) => {
        const child = defaultShell(cmd, opts);
        child.on('error', () => undefined); // runCommand handles the error; observe only close here
        close = new Promise((resolve) => child.once('close', (...args) => resolve(args)));
        return child;
      };
      const result = await runCommand(shell, ctx, { command, cwd: dir, timeoutSeconds: 1 });
      assert.match(JSON.stringify(result.content), /exit timeout/);
      await close;
    } else {
      const stop = new AbortController();
      t.after(() => stop.abort());
      const child = defaultShell(command, { cwd: dir, signal: stop.signal });
      const close = once(child, 'close');
      child.stdout?.resume();
      child.stderr?.resume();
      const pids = await until(readTree, 'fixture did not start');
      assert.ok(pids.every(alive), 'tree existed before cleanup');
      if (end === 'cancel') stop.abort();
      if (end === 'control EOF') child.stdin!.end(); // same EOF as abrupt runtime exit
      const [code] = await close;
      if (end === 'control EOF') assert.equal(code, 1);
    }

    const pids = await until(readTree, 'fixture never registered descendants');
    await until(() => pids.every((pid) => !alive(pid)) || undefined, 'one or more descendants outlived the job');
    assert.match(String((await neighborReady)[0]), /neighbor/);
    assert.ok(alive(neighbor.pid!), 'one call must not kill the other');
    const neighborClose = once(neighbor, 'close');
    control.abort();
    await neighborClose;
  });
}

test('a redirected Start-Process child survives a successful shell exit', WIN, async (t) => {
  assert.ok(shellJobBroker(), 'CI must use the real job wrapper');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autark-shell detached-'));
  const ready = path.join(dir, 'ready'), stopFile = path.join(dir, 'stop');
  const script = path.join(dir, 'job.cjs');
  let pid: number | undefined;
  t.after(async () => {
    writeFileSync(stopFile, 'stop');
    if (pid !== undefined) await until(() => !alive(pid!) || undefined, 'detached fixture did not stop');
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  writeFileSync(script, [
    "const fs = require('node:fs');",
    "const [ready, stop] = process.argv.slice(2);",
    "fs.writeFileSync(ready, String(process.pid));",
    "const timer = setInterval(() => { if (fs.existsSync(stop)) clearInterval(timer); }, 50);",
    "setTimeout(() => clearInterval(timer), 20_000).unref();",
  ].join('\n'));
  const quotedArgs = [script, ready, stopFile].map((arg) => '"' + arg + '"').join(' ');
  const command = [
    `$p = Start-Process -FilePath ${quote(process.execPath)} -ArgumentList ${quote(quotedArgs)} -WindowStyle Hidden -PassThru`,
    `-RedirectStandardOutput ${quote(path.join(dir, 'stdout.log'))} -RedirectStandardError ${quote(path.join(dir, 'stderr.log'))};`,
    '$p.Id; exit 17',
  ].join(' ');
  const controller = new AbortController();
  t.after(() => controller.abort());
  const child = defaultShell(command, { cwd: dir, signal: controller.signal });
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  child.stdout?.on('data', (data: Buffer) => stdout.push(data));
  child.stderr?.on('data', (data: Buffer) => stderr.push(data));
  const [code] = await once(child, 'close');
  assert.equal(code, 17, Buffer.concat(stderr).toString('utf8'));
  pid = Number(Buffer.concat(stdout).toString('utf8').trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Start-Process returned its child PID');
  const running = await until(() => {
    try { return Number(readFileSync(ready, 'utf8')) || undefined; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  }, 'normal exit reaped the detached child');
  assert.equal(running, pid);
  assert.ok(alive(pid), 'a normal shell return keeps Start-Process alive');
});

test('inherited child pipes drain within the bound and incomplete secret output is withheld', WIN, async (t) => {
  assert.ok(shellJobBroker(), 'real compiled wrapper required');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autark-shell drain-'));
  const script = path.join(dir, 'root.cjs');
  const ready = path.join(dir, 'ready'), stopFile = path.join(dir, 'stop');
  let pid: number | undefined;
  t.after(async () => {
    writeFileSync(stopFile, 'stop');
    if (pid !== undefined) await until(() => !alive(pid!) || undefined, 'inherited-pipe fixture did not stop');
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  writeFileSync(script, `
    const fs = require('node:fs');
    const { spawn } = require('node:child_process');
    if (process.argv[2] === 'child') {
      fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid));
      const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(stopFile)})) clearInterval(timer); }, 30);
      setTimeout(() => clearInterval(timer), 20_000).unref();
    } else {
      process.stdout.write('sensitive-value-prefix');
      spawn(process.execPath, [__filename, 'child'], { stdio: 'inherit', detached: true, windowsHide: true }).unref();
    }
  `);
  const control = new AbortController();
  t.after(() => control.abort());
  const ctx = {
    signal: control.signal, status() {},
    services: { secrets: { redact: (text: string) => text.replaceAll('sensitive-value-prefix-and-rest', 'secret://fixture') } },
  } as unknown as ToolContext;
  const start = Date.now();
  const shell: ShellSpawn = (_cmd, options) => spawnWindowsShell(process.execPath, [script], options);
  const result = await runCommand(shell, ctx, { command: 'synthetic inherited-pipe test', cwd: dir, timeoutSeconds: 10 });
  const output = JSON.stringify(result.content);
  assert.match(output, /exit 0/);
  assert.match(output, /\[command output withheld\]/);
  assert.doesNotMatch(output, /sensitive-value/);
  assert.ok(Date.now() - start < 8_000, 'does not wait for the 20-second descendant');
  pid = Number(readFileSync(ready, 'utf8'));
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && alive(pid), 'normal root exit preserves background work');
});
