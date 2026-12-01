// Secure mode narrows, never replaces, the Plus per-agent access policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { accessPermissions } from '../../../src/runtime/engines/codex/access.ts';
import type { TurnAccessPolicy } from '../../../src/runtime/engines/types.ts';
import { needsOf } from '../../../src/runtime/security/tool-gate.ts';

const policy = (patch: Partial<TurnAccessPolicy> = {}): TurnAccessPolicy => ({ mode: 'project', writable: [], network: true, networkDenied: false, decide: async () => ({ allow: false, message: 'Blocked by the agent policy' }), ...patch });

test('Plus read-only policy stays read-only even when the company allows writes', () => {
  const permissions = accessPermissions(policy({ mode: 'read', network: false }), 'full', path.resolve('work'), { write: 'all', commands: 'yes', web: 'yes' });
  assert.deepEqual(permissions.sandboxPolicy, { type: 'readOnly', networkAccess: false });
  assert.equal(permissions.approvalPolicy, 'never');
});

test('Plus project sandbox intersects the company roots and retains private-temp exclusion', () => {
  const work = path.resolve('work');
  const allowed = path.join(work, 'allowed');
  const permissions = accessPermissions(policy(), 'full', work, { write: [allowed, path.resolve('elsewhere')], commands: 'ask', web: 'chosen' });
  assert.deepEqual(permissions.sandboxPolicy, { type: 'workspaceWrite', writableRoots: [allowed], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true });
  assert.equal(permissions.approvalPolicy, 'untrusted');
});

test('Plus agent id alias cannot bypass the team switch, and issue publication passes publish', () => {
  const action = { summary: 'change', external: false };
  const ctx = { agentId: 'ag_self' };
  assert.deepEqual(needsOf({ name: 'agents.update', category: 'write_system' }, { id: 'ag_other' }, action, ctx), [{ capability: 'team' }]);
  assert.deepEqual(needsOf({ name: 'agents.update', category: 'write_system' }, { id: 'ag_self' }, action, ctx), []);
  assert.deepEqual(needsOf({ name: 'feedback.issue', category: 'write_system' }, { preview: false }, action, ctx), [{ capability: 'publish' }]);
});
