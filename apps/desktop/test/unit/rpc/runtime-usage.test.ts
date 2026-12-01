// MM9: system.resources reports the runtime process itself (compose/network.ts runtimeUsage):
// memory (rss, heap), CPU time and the CPU share of one core since the previous read, and the
// resident knowledge vector index (worker threads, vector memory).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeUsage } from '../../../src/runtime/compose/network.ts';

test('runtime usage: memory, CPU share since the previous read and the vector index', () => {
  const mark = { cpuMs: 0, uptimeMs: 0 };
  const first = runtimeUsage(mark, { workers: 1, bytes: 5 * 1024 * 1024 });
  assert.equal(first.pid, process.pid);
  assert.ok(first.rssMb > 0 && first.heapUsedMb > 0 && first.rssMb >= first.heapUsedMb, JSON.stringify(first));
  assert.ok(first.cpuMs > 0 && first.uptimeMs > 0);
  assert.deepEqual([first.vectorWorkers, first.vectorIndexMb], [1, 5]);
  assert.ok(mark.cpuMs > 0 && mark.uptimeMs > 0, 'the read is the next mark');

});

test('runtime usage: CPU deltas use process time, independently of OS scheduling and timer resolution', (t) => {
  let user = 300_000;
  let uptime = 10;
  t.mock.method(process, 'cpuUsage', () => ({ user, system: 0 }));
  t.mock.method(process, 'uptime', () => uptime);
  const mark = { cpuMs: 0, uptimeMs: 0 };
  const first = runtimeUsage(mark);
  user += 60_000;
  uptime += 0.06;
  const busy = runtimeUsage(mark, { workers: 0, bytes: 0 });
  assert.equal(busy.cpuPercent, 100, '60ms CPU during 60ms elapsed uses one core');
  assert.deepEqual([busy.vectorWorkers, busy.vectorIndexMb], [0, 0], 'after the idle unload');
  assert.ok(busy.cpuMs >= first.cpuMs);
  uptime += 0.06;
  assert.equal(runtimeUsage(mark).cpuPercent, 0, 'no CPU delta is idle');
  assert.equal(runtimeUsage(mark).cpuPercent, 0, 'equal uptime does not divide by zero');
});
