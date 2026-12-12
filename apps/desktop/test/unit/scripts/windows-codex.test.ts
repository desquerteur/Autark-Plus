// Owns: release checks for stale Windows packages and unverified launches. Never: reads a real profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { checkArchive, checkLaunches } from '../../../scripts/windows-codex.mjs';

const runtime = 'app.companies?.dir AUTARK_CODEX_EXE codex-exe.txt could not be read codex-code-mode-host.exe changed. Check the selected Codex bundle';
const files = { 'app/main.cjs': 'companies:dir --updated', 'app/runtime.mjs': runtime, 'app/runtime-cli.mjs': runtime };
const verify = (changes: Record<string, string>) => {
  const app: Record<string, string> = { ...files, ...changes };
  checkArchive(Object.keys(app), (name: string) => app[name]);
};

test('both packaged runtimes must support durable selection and respawn validation', () => {
  verify({});
  for (const name of ['app/runtime.mjs', 'app/runtime-cli.mjs']) {
    assert.throws(() => verify({ [name]: 'AUTARK_CODEX_EXE' }), /missing/);
    assert.throws(() => verify({ [name]: runtime.replace('changed.', '') }), /missing/);
  }
  assert.throws(() => verify({ 'app/main.cjs': 'companies:dir' }), /missing/);
  assert.throws(() => verify({ '\\resources\\Codex-Exe.txt': '' }), /local/);
  assert.throws(() => verify({ 'app/runtime.mjs': runtime + ' C:\\Users\\example\\bin\\codex.exe' }), /local/);
});

test('approval needs two independent no-override launches and completed direct plan runs on the same candidate', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE runs(id, engine, model, effort, status, error, cost_basis, cost_usd, started_at, ended_at, route, account_id, split_id, model_calls)");
  db.exec(`CREATE TABLE splits(id, model, effort, context, status, attempts, group_id, idx);
    CREATE TABLE split_groups(id, parent_run_id);
    CREATE TABLE run_items(run_id, kind, name, data);`);
  const item = db.prepare("INSERT INTO run_items VALUES (?, ?, 'agents.split', ?)");
  for (const start of [100, 200]) {
    db.prepare("INSERT INTO splits VALUES (?, 'codex:gpt-6.3-astra', 'high', 'brief', 'done', 1, ?, 1)").run(start, 'sgr_' + start);
    db.prepare('INSERT INTO split_groups VALUES (?, ?)').run('sgr_' + start, 'parent');
    const callId = 'call_' + start;
    const args = JSON.stringify({ parts: [{ model: 'codex:gpt-6.3-astra', effort: 'high' }] });
    item.run('parent', 'tool_call', JSON.stringify({ callId, args }));
    const text = start === 100 ? '# Split results\n(group sgr_100)' : JSON.stringify({ ok: true, groupId: 'sgr_200' });
    item.run('parent', 'tool_result', JSON.stringify({ callId, ok: true, output: { content: [{ type: 'text', text }] } }));
    db.prepare("INSERT INTO runs VALUES (?, 'codex', 'codex:gpt-6.3-astra', 'high', 'done', NULL, 'plan', NULL, ?, ?, ?, 'account', ?, 1)")
      .run('run_' + start, start, start + 5, JSON.stringify({ by: 'request', effortBy: 'request', reason: 'requested by the agent · chat' }), start);
  }
  const hash = 'a'.repeat(64);
  const launch = (pid: number) => ({ pid, startedAt: pid - 10, runId: 'run_' + pid, asarSha256: hash,
    overridePresent: false, selectedPairVerified: true, ready: true, noFallback: true, cliVersion: '1.2.3' });
  const shortcut = launch(100);
  const updater = launch(200);
  const check = (patch: object) => checkLaunches(db, hash, { shortcut, updater: { ...updater, ...patch } });
  check({});
  checkLaunches(db, hash, { shortcut: updater, updater: shortcut });
  assert.throws(() => checkLaunches(db, hash, { shortcut }));
  assert.throws(() => check({ startedAt: 104 }));
  for (const patch of [{ overridePresent: true }, { selectedPairVerified: false }, { ready: false }, { noFallback: undefined },
    { runId: shortcut.runId }, { pid: shortcut.pid }, { startedAt: 201 }, { asarSha256: 'bad' }, { cliVersion: 'older' }]) {
    assert.throws(() => check(patch));
  }
  for (const change of [
    "UPDATE run_items SET data=replace(data,'gpt-6.3-astra','other') WHERE kind='tool_call'",
    "DELETE FROM run_items WHERE kind='tool_result'",
    "INSERT INTO run_items SELECT * FROM run_items WHERE kind='tool_result'",
    "INSERT INTO runs SELECT * FROM runs WHERE id='run_200'",
    "UPDATE runs SET route=replace(route,'chat','chat · fallback order in Settings')",
    ...[{ accountSwitch: {} }, { failover: {} }, { modelSet: 'in-turn' }].map(note =>
      `INSERT INTO run_items VALUES ('run_200','note',NULL,'${JSON.stringify(note)}')`),
  ]) {
    db.exec('SAVEPOINT bad; ' + change);
    assert.throws(() => check({}), change);
    db.exec('ROLLBACK TO bad; RELEASE bad');
  }
  // Even an unavailable model can leave by=request when only the effort was honored.
  for (const change of ["model='other'", "effort='medium'", "attempts=2", "status='running'"]) {
    db.exec("SAVEPOINT bad; UPDATE splits SET " + change + " WHERE id=200");
    assert.throws(() => check({}), change);
    db.exec('ROLLBACK TO bad; RELEASE bad');
  }
  for (const change of ["model_calls=2", "split_id=NULL", "effort='medium'", "engine='other'", "model='other'", "status='running'", "error='failure'",
    "cost_basis='provider'", "cost_usd=1", "account_id=NULL", "route='{}'",
    `route='{"by":"request","effortBy":"request","reason":"asked for another model"}'`,
    `route='{"standIn":true,"by":"request","effortBy":"request","reason":"requested by the agent · chat"}'`]) {
    db.exec("SAVEPOINT bad; UPDATE runs SET " + change + " WHERE id='run_200'");
    assert.throws(() => check({}), change);
    db.exec('ROLLBACK TO bad; RELEASE bad');
  }
});
