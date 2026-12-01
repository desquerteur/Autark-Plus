// Upstream b43f1e9a: SECURITY.md names Secure mode's known limits. Each claim the section makes is checked against the code
// it describes, so the document cannot drift from the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { siteListed, siteOf } from '../../../src/shared/model/security-settings.ts';
import { turnPermissions } from '../../../src/runtime/engines/codex/isolation.ts';

const doc = readFileSync(path.resolve(import.meta.dirname, '../../../../../SECURITY.md'), 'utf8');
const section = doc.split(/^## /m).find((part) => part.startsWith('Secure mode: known limits')) ?? '';

test('SECURITY.md has the Secure mode known-limits section with each limit', () => {
  assert.ok(section, 'the "Secure mode: known limits" section exists');
  for (const limit of ['**Content inside a page.**', '**Search text.**', '**Subdomains on "Always".**', '**Codex with files open everywhere.**', '**Your own Chrome.**']) {
    assert.ok(section.includes(limit), `names ${limit}`);
  }
});

test('the documented limits hold in the code: www. is the site itself, subdomains count, Codex with Files on all runs without sandbox', () => {
  assert.match(section, /allowing `www\.example\.com` opens `\*\.example\.com`/);
  const allowed = siteOf('www.example.com');
  assert.equal(allowed, 'example.com');
  assert.ok(siteListed([allowed], siteOf('docs.example.com')), 'a subdomain counts with the allowed site');
  assert.ok(!siteListed([allowed], siteOf('example.org')));

  assert.match(section, /Files set to all folders, Codex turns run without its sandbox/);
  const open = turnPermissions('full', { write: 'all', commands: 'yes', web: 'chosen' }) as { sandboxPolicy: { type: string } };
  assert.equal(open.sandboxPolicy.type, 'dangerFullAccess');
  const chosen = turnPermissions('full', { write: ['C:\\work'], commands: 'yes', web: 'chosen' }) as { sandboxPolicy: { type: string; networkAccess?: boolean } };
  assert.equal(chosen.sandboxPolicy.type, 'workspaceWrite', 'Files on chosen folders keeps the sandbox');
  assert.equal(chosen.sandboxPolicy.networkAccess, false, '… and its network asks per site');
});
