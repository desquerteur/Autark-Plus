// Security settings: closed disk edits, PC-local state and Plus compatibility.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SettingsStore } from '../../../src/runtime/settings/service.ts';
import { validateSecurity } from '../../../src/runtime/settings/security-keys.ts';
import { parseText } from '../../../src/runtime/settings/schema.ts';
import { securityDefaults, siteListed } from '../../../src/shared/model/security-settings.ts';
import { syncedSettings } from '../../../src/runtime/devices/sync/settings.ts';
import { clock, memoryDb, recordingBus, tempDir } from '../store/helpers.ts';

test('Secure defaults restrict new sites; absent site and peer keys remain backward compatible', () => {
  const security = securityDefaults('secure');
  assert.equal(security.web, 'chosen');
  assert.equal(security.webDomains, undefined);
  validateSecurity(security, (key) => { throw new Error(key); });
  assert.equal(siteListed(['example.com'], 'api.example.com'), true);
  assert.equal(siteListed(['example.com'], 'badexample.com'), false);
  for (const bad of ['https://example.com', 'example.com/path', 'bad domain']) {
    assert.throws(() => validateSecurity({ ...security, webDomains: [bad] }, (key) => { throw new Error(key); }), /security.webDomains/);
  }
});

test('security stays PC-local and offline file edits cannot reopen it', () => {
  const temp = tempDir('security-settings-');
  const db = memoryDb();
  const { bus } = recordingBus();
  const deps = { db, bus, clock: clock(), dataDir: temp.dir };
  let store = new SettingsStore(deps);
  try {
    store.get();
    store.update({ security: securityDefaults('secure') });
    assert.equal(Object.hasOwn(syncedSettings(store.get()), 'security'), false);
    store.close();
    const file = path.join(temp.dir, 'settings.json');
    const data = parseText(readFileSync(file, 'utf8')).data!;
    data.security = securityDefaults('trust');
    writeFileSync(file, JSON.stringify(data));
    store = new SettingsStore(deps);
    assert.equal(store.get().security?.mode, 'secure');
    assert.match(store.notice() ?? '', /Security/);
    assert.ok(store.get().personality, 'Plus personality retained');
    assert.ok(store.get().appearance, 'Plus appearance retained');
  } finally { store.close(); temp.cleanup(); }
});
