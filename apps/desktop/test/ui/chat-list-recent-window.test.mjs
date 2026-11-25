// Real Electron check of Plus #63 part 1 (upstream 83b6d70c, a6df3cf9) with the demo engine in an isolated profile:
//   * the chat list shows what was worked with in the last 7 days; with the window's clock 8 days on, quiet chats fold
//     into the collapsed "Older than 7 days" group (nothing lost: it opens and lists them), and come back on top at today;
//   * the search finds an agent by its role under "People", with its team line and Message, which opens its 1:1;
//   * archiving an agent archives its default 1:1 with it ("Archived"), restoring it brings the 1:1 back;
//   * light and dark screenshots; no renderer errors.
// Owns: these user paths. Never: touches the person's profile.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { connect } from '../e2e/lib/runtime-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const electronPath = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const DAY = 24 * 60 * 60 * 1000;

test('Chats: 7 days on top, Older folded; People by role with Message; an archived agent takes its 1:1 along', { timeout: 240_000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'workforce-chat-recent-'));
  const shots = process.env.SCREENSHOTS ? path.resolve(process.env.SCREENSHOTS) : path.join(profile, 'shots');
  await mkdir(shots, { recursive: true });
  const app = await electron.launch({
    executablePath: electronPath, args: [root], cwd: root, timeout: 60_000,
    env: { ...process.env, WORKFORCE_TEST_DATA: profile, WORKFORCE_FAKE_ENGINE: '1', ELECTRON_ENABLE_LOGGING: '0' },
  });
  let rpc;
  t.after(async () => {
    rpc?.close?.();
    await app.close().catch(() => undefined);
    if (!process.env.SCREENSHOTS) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
  });

  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.shell', { timeout: 60_000 });
  await app.evaluate(({ BrowserWindow }) => { const [win] = BrowserWindow.getAllWindows(); win.setSize(1280, 820); });
  const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, `${name}.png`) }); };
  const info = JSON.parse(await readFile(path.join(profile, 'runtime.json'), 'utf8'));
  rpc = await connect(info.port, info.token, 'cli');
  await rpc.call('settings.update', { onboarding: { step: 'done' } });

  const ledger = await rpc.call('agents.create', { name: 'Ledger', role: 'Bookkeeper for invoices and receipts' });
  const direct = await rpc.call('chats.direct', { memberId: ledger.id });
  const quiet = await rpc.call('chats.create', { title: 'Quiet plan', agentIds: [ledger.id] });

  const list = page.locator('.chat-list');
  const mainRows = list.locator(':scope > .chat-rows .row-title, .chat-list-main .row-title');
  const older = list.locator('.older-chats');
  const rowIn = (scope, text) => scope.locator('.row-title', { hasText: text });
  const showChats = async () => { await page.evaluate(() => { location.hash = '#/day'; }); await page.evaluate(() => { location.hash = '#/chats'; }); await list.waitFor(); };

  // ---- today: both new chats are on top, no Older group
  await showChats();
  await rowIn(list, 'Quiet plan').waitFor();
  assert.equal(await older.count(), 0, 'nothing older than 7 days yet');

  // ---- the window's clock 8 days on: the quiet chats fold into "Older than 7 days", which opens and lists them
  await page.clock.setFixedTime(new Date(Date.now() + 8 * DAY));
  await showChats();
  await older.waitFor();
  const toggle = older.locator('.section-toggle');
  assert.match(await toggle.textContent(), /Older than 7 days/);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'folded by default');
  assert.equal(await rowIn(older, 'Quiet plan').count(), 0, 'folded: its rows wait');
  await shot('recent-01-older-folded-light');
  await toggle.click();
  await rowIn(older, 'Quiet plan').waitFor();
  assert.ok(Number(await older.locator('.nav-count').textContent()) >= 2, 'the quiet chat and the empty 1:1 are there');
  await page.emulateMedia({ colorScheme: 'dark' }); await shot('recent-02-older-open-dark'); await page.emulateMedia({ colorScheme: 'light' });
  await toggle.click();

  // ---- the search: an agent by its role, under People, with its line and Message
  await page.getByRole('button', { name: 'Search chats and people' }).first().click();
  const field = page.getByPlaceholder('Name, role or chat');
  await field.fill('bookkeeper');
  const hit = list.locator('.people-hits .people-hit', { hasText: 'Ledger' });
  await hit.waitFor();
  assert.match(await list.locator('.people-hits .menu-title').textContent(), /People/);
  await shot('recent-03-people-by-role-light');
  await hit.getByRole('button', { name: 'Message' }).click();
  await page.waitForFunction((id) => location.hash.includes(id), direct.id);
  await page.keyboard.press('Escape');

  // ---- back at today: the chats are on top again
  await page.clock.setFixedTime(new Date());
  await showChats();
  await rowIn(list, 'Quiet plan').waitFor();
  assert.equal(await rowIn(older, 'Quiet plan').count(), 0);

  // ---- archiving the agent archives its default 1:1 with it; restoring brings it back
  const summary = () => rpc.call('chats.get', { id: direct.id });
  const directRow = list.locator('.row-title', { hasText: /^Ledger$/ });
  await directRow.waitFor();
  assert.equal(await list.locator('.archived-chats .row-title', { hasText: /^Ledger$/ }).count(), 0);
  await rpc.call('agents.archive', { id: ledger.id });
  for (let i = 0; i < 40 && (await summary())?.archivedAt === undefined; i++) await page.waitForTimeout(150);
  assert.notEqual((await summary())?.archivedAt, undefined, 'the default 1:1 is archived with its agent');
  await page.waitForFunction(() => ![...document.querySelectorAll('.chat-list .row-title')].some((el) => el.textContent === 'Ledger' && !el.closest('.archived-chats')));
  await shot('recent-04-agent-archived-light');
  await rpc.call('agents.restore', { id: ledger.id });
  for (let i = 0; i < 40 && (await summary())?.archivedAt !== undefined; i++) await page.waitForTimeout(150);
  assert.equal((await summary())?.archivedAt, undefined, 'restored: the 1:1 is back');
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-list .row-title')].some((el) => el.textContent === 'Ledger' && !el.closest('.archived-chats') && !el.closest('.older-chats')));
  assert.ok(quiet.id);

  assert.deepEqual(errors, [], 'no renderer errors');
  t.diagnostic(`screenshots: ${shots}`);
});
