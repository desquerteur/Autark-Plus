// Owns: Windows release packaging checks and the separate local coding-resume gate.
// Never: launches an app, changes a profile or uploads launch observations.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { extractFile, listPackage } from '@electron/asar';

export function checkArchive(names, read) {
  assert(!names.some(name => /(^|[\\/])(codex-exe\.txt|codex\.exe|codex-code-mode-host\.exe)$/i.test(name)),
    'Unexpected local Codex selection or bundle in ASAR');
  function requireMarkers(name, markers) {
    const source = read(name);
    assert(!/[a-z]:[\\/]+Users[\\/]/i.test(source), 'Unexpected local user path in ' + name);
    for (const marker of markers) assert(source.includes(marker), name + ' missing ' + marker);
  }
  requireMarkers('app/main.cjs', ['companies:', '--updated']);
  for (const name of ['app/runtime.mjs', 'app/runtime-cli.mjs']) {
    requireMarkers(name, ['app.companies?.dir', 'AUTARK_CODEX_EXE', 'codex-exe.txt could not be read',
      'codex-code-mode-host.exe', 'changed. Check the selected Codex bundle']);
  }
}

// A part can be retuned. Match its original parent call through the successful result, not just splits.model.
function checkOriginalRequest(db, run) {
  const events = db.prepare("SELECT kind, data FROM run_items WHERE run_id=? AND name='agents.split' AND kind IN ('tool_call','tool_result')")
    .all(run.parent_run_id).map(row => ({ kind: row.kind, data: JSON.parse(row.data) }));
  const results = events.filter(({ kind, data }) => kind === 'tool_result' && data.ok === true &&
    data.output?.content?.some(item => {
      if (item.type !== 'text' || typeof item.text !== 'string') return false;
      if (item.text.startsWith('# Split results')) return item.text.includes('(group ' + run.group_id + ')');
      try {
        const result = JSON.parse(item.text);
        return result.ok === true && result.groupId === run.group_id;
      } catch { return false; }
    }));
  assert(results.length === 1 && results[0].data.callId, 'Missing or ambiguous split result');
  const calls = events.filter(({ kind, data }) => kind === 'tool_call' && data.callId === results[0].data.callId);
  assert(calls.length === 1, 'Missing or ambiguous split request');
  const part = JSON.parse(calls[0].data.args).parts[run.idx - 1];
  assert(part?.model === run.model && part.effort === run.effort && (part.context ?? 'brief') === 'brief',
    'Original smoke request differs from the completed run');
}

// Process observations are signed off by the operator. Check the actual journal, not saved model policies.
export function checkLaunches(db, hash, { shortcut, updater }) {
  // by=request can reflect effort alone, even if an unavailable model fell back to the parent.
  const query = db.prepare(`SELECT r.engine,r.model,r.effort,r.status,r.error,r.cost_basis,r.cost_usd,
      r.started_at,r.ended_at,r.route,r.account_id,r.split_id,s.group_id,s.idx,g.parent_run_id
    FROM runs r JOIN splits s ON s.id=r.split_id JOIN split_groups g ON g.id=s.group_id
    WHERE r.id=? AND s.model=r.model AND s.effort=r.effort AND s.context='brief'
      AND s.status='done' AND s.attempts=1 AND r.model_calls=1
      AND (SELECT count(*) FROM runs WHERE split_id=s.id)=1`);
  assert(shortcut && updater, 'Both shortcut and updater observations required');
  const launches = [shortcut, updater].sort((a, b) => a.startedAt - b.startedAt);
  const parts = new Set();
  for (const launch of launches) {
    assert(launch && launch.asarSha256 === hash, 'Missing launch or ASAR mismatch');
    assert(Number.isSafeInteger(launch.pid) && launch.pid > 0 && Number.isSafeInteger(launch.startedAt) && launch.startedAt > 0,
      'Missing process identity');
    assert(launch.overridePresent === false && launch.selectedPairVerified === true && launch.ready === true &&
      launch.noFallback === true && /^\d+\.\d+\.\d+$/.test(launch.cliVersion), 'Unverified launch or fallback');
    const run = query.get(launch.runId);
    assert(run && run.started_at >= launch.startedAt && run.ended_at >= run.started_at &&
      run.status === 'done' && run.error === null, 'Missing, stale or failed smoke');
    checkOriginalRequest(db, run);
    const notes = db.prepare("SELECT data FROM run_items WHERE run_id=? AND kind='note'").all(launch.runId);
    for (const { data } of notes) {
      const note = JSON.parse(data);
      assert(!('accountSwitch' in note || 'failover' in note || note.modelSet === 'in-turn'), 'Route changed during smoke');
    }
    parts.add(run.split_id);
    const route = JSON.parse(run.route);
    assert(run.engine === 'codex' && run.model === 'codex:gpt-6.3-astra' && run.effort === 'high' &&
      route?.by === 'request' && route.effortBy === 'request' && !route.standIn &&
      route.reason === 'requested by the agent · chat', 'Not a direct Astra 6.3/high request');
    assert(run.account_id && run.cost_basis === 'plan' && (run.cost_usd === null || run.cost_usd === 0), 'Not included plan usage');
    if (launch === launches[0]) assert(run.ended_at < launches[1].startedAt, 'Overlapping launch evidence');
  }
  assert(parts.size === 2 && shortcut.pid !== updater.pid && shortcut.runId !== updater.runId && shortcut.cliVersion === updater.cliVersion,
    'Need distinct processes and runs using the same CLI version');
}

if (import.meta.main ?? (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)) {
  const [mode, archive, journal, evidence] = process.argv.slice(2);
  assert((mode === '--package' && !journal) || (mode === '--approve' && journal && evidence),
    'Expected --package app.asar or --approve app.asar workforce.db launches.json');
  checkArchive(listPackage(archive), name => extractFile(archive, name).toString('utf8'));
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
  console.log('Windows ASAR SHA-256 (static check only):', hash);
  if (mode === '--approve') {
    const db = new DatabaseSync(journal, { readOnly: true });
    try { checkLaunches(db, hash, JSON.parse(readFileSync(evidence, 'utf8'))); }
    finally { db.close(); }
    console.log('Shortcut and updater route checks passed for this ASAR.');
  }
}
