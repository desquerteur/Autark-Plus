// Upstream 6dc8647a: the broker build compiles in its own fresh temp folder per run. A fixed name
// ('autark-broker-build') let a leftover or concurrent entry of that name break or race the build.
// Runs a copy of build.ps1 and its sources in a sandbox, so the tracked signed AutarkDesktopBroker.exe is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RES = path.resolve(import.meta.dirname, '../../../resources');
const CSC = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const skip = process.platform !== 'win32' ? 'Windows only' : !existsSync(CSC) ? 'no .NET Framework csc.exe' : false;

test('broker build: a leftover "autark-broker-build" entry in TEMP neither breaks the build nor is deleted by it', { skip, timeout: 180_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'autark-broker-build-test-'));
  try {
    const broker = path.join(root, 'broker'), computer = path.join(root, 'computer'), temp = path.join(root, 'temp');
    for (const dir of [broker, computer, temp]) mkdirSync(dir);
    for (const file of readdirSync(path.join(RES, 'broker'))) {
      if (file.endsWith('.cs') || file === 'build.ps1') copyFileSync(path.join(RES, 'broker', file), path.join(broker, file));
    }
    copyFileSync(path.join(RES, 'computer', 'windows-helper.ps1'), path.join(computer, 'windows-helper.ps1'));
    // Something else owns the old fixed name (a stale run, another build): a file, so a shared folder cannot be made there.
    const foreign = path.join(temp, 'autark-broker-build');
    writeFileSync(foreign, 'not yours');
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(broker, 'build.ps1')], {
      env: { ...process.env, TEMP: temp, TMP: temp }, encoding: 'utf8', windowsHide: true, timeout: 170_000,
    });
    assert.equal(run.status, 0, `build failed:\n${run.stdout}\n${run.stderr}`);
    assert.ok(existsSync(path.join(broker, 'AutarkDesktopBroker.exe')), 'the exe is built next to the copied script');
    assert.ok(existsSync(foreign), 'the foreign entry stays');
    assert.deepEqual(readdirSync(temp), ['autark-broker-build'], 'the build removes only its own temp folder');
    assert.match(run.stdout, /[0-9a-f]{64} {2}ShellJob\.cs/, 'ShellJob.cs is compiled in and hashed');
    // The freshly built exe answers the shell-job role the runtime negotiates (shell-job.ts) and runs a command in its job.
    const exe = path.join(broker, 'AutarkDesktopBroker.exe');
    const probe = spawnSync(exe, ['shell-job-v1', '--capability'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    assert.equal(probe.status, 0);
    assert.equal(probe.stdout.trim(), 'autark-shell-job-v1');
    const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    // stdin is the runtime-lifetime pipe: it stays open while the job runs (its EOF would reap the job).
    const child = spawn(exe, ['shell-job-v1', ps, '-NoProfile', '-NonInteractive', '-Command', "Write-Output 'job-ok'; exit 7"], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
    const [code] = await Promise.race([once(child, 'close'), wait(30_000).then(() => { child.kill(); throw new Error('job wrapper did not finish'); })]);
    child.stdin.end();
    assert.equal(out.trim(), 'job-ok');
    assert.equal(code, 7, 'the shell exit code comes back through the job wrapper');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
