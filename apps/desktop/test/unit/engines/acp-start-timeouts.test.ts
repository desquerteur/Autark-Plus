// #24: a freshly npm-installed Gemini CLI on Windows answers ACP initialize only after 16–29.5 s and `--help` after
// 15.5 s (measured on lexivers, Dec 2026). The start budget must hold such a CLI, and the sign-in flow's own
// deadline must lie above the runtime's start budget, so a slow start is never cut off as "could not start".
// Owns: nothing in production. Never starts a real CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INITIALIZE_TIMEOUT_MS, initialize, type AcpConnection } from '../../../src/runtime/engines/acp/protocol.ts';
import { HELP_TIMEOUT_MS } from '../../../src/runtime/engines/acp/providers.ts';
import { START_WAIT_MS } from '../../../src/ui/onboarding/plan-setup.ts';

const MEASURED_INITIALIZE_MS = 29_500;
const MEASURED_HELP_MS = 15_500;

function fakeConn(seen: Array<number | undefined>): AcpConnection {
  return {
    request: async (method: string, _params: unknown, timeoutMs?: number) => {
      assert.equal(method, 'initialize');
      seen.push(timeoutMs);
      return { protocolVersion: 1, agentCapabilities: {}, authMethods: [] };
    },
  } as unknown as AcpConnection;
}

test('#24: initialize waits INITIALIZE_TIMEOUT_MS by default, well above the slowest measured Gemini CLI answer', async () => {
  const seen: Array<number | undefined> = [];
  const info = await initialize(fakeConn(seen), '0.0.0-test');
  assert.equal(info.protocolVersion, 1);
  assert.deepEqual(seen, [INITIALIZE_TIMEOUT_MS]);
  assert.ok(INITIALIZE_TIMEOUT_MS >= 2 * MEASURED_INITIALIZE_MS, `initialize budget ${INITIALIZE_TIMEOUT_MS} ms`);
});

test('#24: a caller can still give initialize its own timeout', async () => {
  const seen: Array<number | undefined> = [];
  await initialize(fakeConn(seen), '0.0.0-test', 5_000);
  assert.deepEqual(seen, [5_000]);
});

test('#24: --help is given time for a slow first start, and the sign-in deadline lies above the whole start budget', () => {
  assert.ok(HELP_TIMEOUT_MS >= MEASURED_HELP_MS * 1.5, `--help budget ${HELP_TIMEOUT_MS} ms`);
  assert.ok(START_WAIT_MS > HELP_TIMEOUT_MS + INITIALIZE_TIMEOUT_MS, `START_WAIT_MS ${START_WAIT_MS} ms`);
});
