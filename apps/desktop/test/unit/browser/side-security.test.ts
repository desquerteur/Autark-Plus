import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sideCall, sideWeb } from '../../../src/runtime/browser/side.ts';
import { securityDefaults } from '../../../src/shared/model/security-settings.ts';

test('sideWeb carries only the effective chosen sites, or an empty list for ask; open web and Trust mode stay unchanged', () => {
  const settings = { ...securityDefaults('secure'), webDomains: ['docs.example'] };
  const ctx = { services: { security: { current: () => settings } } };
  assert.deepEqual(sideWeb(ctx as never), { sites: ['docs.example'] });
  settings.web = 'ask';
  assert.deepEqual(sideWeb(ctx as never), { sites: [] });
  settings.web = 'yes';
  assert.equal(sideWeb(ctx as never), undefined);
  settings.mode = 'trust';
  assert.equal(sideWeb(ctx as never), undefined);
});

test('sideCall supplies the effective policy alongside Plus agent/chat routing and fails closed if policy reading fails', async () => {
  const calls: any[] = [];
  let fail = false;
  const ctx = {
    agent: { id: 'ag_test', name: 'Test' }, conversationId: 'chat_test',
    services: {
      security: { current: () => { if (fail) throw new Error('unavailable'); return { ...securityDefaults('secure'), webDomains: ['docs.example'] }; } },
      host: { sideBrowser: async (call: unknown) => { calls.push(call); return { ok: true }; } },
    },
  };
  await sideCall(ctx as never, { action: 'eval', expression: '1', tab: 'web-1', space: 'chat:chat_test' });
  assert.deepEqual(calls, [{ action: 'eval', expression: '1', tab: 'web-1', space: 'chat:chat_test', agent: ctx.agent, chat: 'chat_test', web: { sites: ['docs.example'] } }]);
  fail = true;
  await assert.rejects(sideCall(ctx as never, { action: 'eval', expression: '1' }), /security policy could not be read/);
  assert.equal(calls.length, 1, 'no host action when the policy cannot be read');
});
