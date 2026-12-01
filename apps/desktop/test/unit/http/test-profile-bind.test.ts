import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { bindHostFor, listenHeld } from '../../../src/runtime/http/listen.ts';

test('test profiles bind only loopback unless LAN was explicitly enabled', async () => {
  const isolated = { WORKFORCE_TEST_DATA: 'isolated-profile' };
  for (const bind of ['localhost', 'lan', 'tailscale'] as const) {
    assert.equal(bindHostFor(bind, isolated), '127.0.0.1');
    assert.equal(bindHostFor(bind, { ...isolated, WORKFORCE_TEST_LAN: 'true' }), '127.0.0.1');
  }
  const server = createServer();
  try {
    await listenHeld(server, bindHostFor('lan', isolated), 0);
    assert.equal((server.address() as AddressInfo).address, '127.0.0.1');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('normal profiles and explicit LAN tests retain the configured bind', () => {
  for (const env of [{}, { WORKFORCE_TEST_DATA: '', WORKFORCE_TEST_LAN: '1' }, { WORKFORCE_TEST_DATA: 'profile', WORKFORCE_TEST_LAN: '1' }]) {
    assert.equal(bindHostFor('localhost', env), '127.0.0.1');
    assert.equal(bindHostFor('lan', env), '0.0.0.0');
    assert.equal(bindHostFor('tailscale', env), '0.0.0.0');
  }
});
