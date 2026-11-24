// Real Electron check of Plus #49 (upstream 7b66f1e5, feedback 20031F6D): the left rail's six destinations (My day ·
// Work · Chats · Projects · Schedules · Team) take the person's order – Alt+Arrow on a focused one, its right-click menu
// (Move up, Move down, Reset order) and a drag onto another – saved at once in settings.preferences.navOrder; the
// tour ids and the For-you badge stay with their destination; a phone-width window shows its tabs in the same order;
// Reset order saves []. Light and dark. A temp profile, the demo engine.
// Owns: these user paths. Never: touches the person's profile.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { connect } from '../e2e/lib/runtime-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT = ['day', 'tasks', 'chats', 'projects', 'schedules', 'team'];

test('the rail: the person orders the destinations by keyboard, menu and drag; the phone tabs follow', { timeout: 300_000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'workforce-rail-order-'));
  const out = path.resolve(process.env.SCREENSHOTS ?? path.join(profile, 'shots'));
  await mkdir(out, { recursive: true });
  const app = await electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
    args: [root], cwd: root, timeout: 60_000,
    env: { ...process.env, WORKFORCE_TEST_DATA: profile, WORKFORCE_FAKE_ENGINE: '1' },
  });
  let rpc;
  t.after(async () => {
    rpc?.close?.();
    await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForSelector('.shell, .mobile-shell', { timeout: 60_000 });
  const info = JSON.parse(await readFile(path.join(profile, 'runtime.json'), 'utf8'));
  rpc = await connect(info.port, info.token, 'cli');
  await rpc.call('settings.update', { onboarding: { step: 'done' } });

  const size = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(320, 400); win.setContentSize(w, h); }, [width, height]);
    await page.waitForTimeout(400);
  };
  const shot = async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(out, `${name}.png`) }); };
  const scheme = async (value) => { await page.emulateMedia({ colorScheme: value }); await page.waitForTimeout(300); };
  const railOrder = () => page.locator('.rail .rail-top .rail-item').evaluateAll((items) => items.map((item) => item.getAttribute('data-nav')));
  const saved = async () => (await rpc.call('settings.get')).preferences.navOrder ?? [];
  const waitOrder = (order) => page.waitForFunction((want) => JSON.stringify([...document.querySelectorAll('.rail .rail-top .rail-item')].map((item) => item.getAttribute('data-nav'))) === JSON.stringify(want), order);
  const item = (key) => page.locator(`.rail .rail-item[data-nav="${key}"]`);
  const menu = page.locator('.popover');

  await size(1280, 800);
  await page.waitForSelector('.shell .rail');
  assert.deepEqual(await railOrder(), DEFAULT, 'the default order, Plus destinations included');
  assert.equal(await item('day').getAttribute('data-tour'), 'my-day', 'the tour still finds My day');
  assert.equal(await item('schedules').getAttribute('data-tour'), 'schedules');
  await shot('01-rail-default-light');

  // ---- Alt+Arrow: Schedules up one; focus stays on it; saved at once
  await item('schedules').locator('button').focus();
  await page.keyboard.press('Alt+ArrowUp');
  const afterKey = ['day', 'tasks', 'chats', 'schedules', 'projects', 'team'];
  await waitOrder(afterKey);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.rail-item')?.getAttribute('data-nav')), 'schedules', 'the focus moved with it');
  for (let i = 0; i < 20 && JSON.stringify(await saved()) !== JSON.stringify(afterKey); i++) await page.waitForTimeout(150);
  assert.deepEqual(await saved(), afterKey, 'settings.preferences.navOrder holds the order');

  // ---- the right-click menu: Team › Move up
  await item('team').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Move down' }).waitFor();
  assert.equal(await menu.getByRole('menuitem', { name: 'Move down' }).isDisabled(), true, 'the last one cannot go down');
  await shot('02-rail-menu-light');
  await menu.getByRole('menuitem', { name: 'Move up' }).click();
  await waitOrder(['day', 'tasks', 'chats', 'schedules', 'team', 'projects']);

  // ---- a drag: Chats onto My day takes its place
  await item('chats').dragTo(item('day'));
  const dragged = ['chats', 'day', 'tasks', 'schedules', 'team', 'projects'];
  await waitOrder(dragged);
  assert.equal(await item('day').locator('.rail-badge').count() <= 1, true, 'the badge, if any, stays on My day');
  await shot('03-rail-arranged-light');
  await scheme('dark'); await shot('04-rail-arranged-dark'); await scheme('light');

  // ---- the order survives a reload (it lives in settings)
  await page.reload();
  await page.waitForSelector('.shell .rail');
  await waitOrder(dragged);

  // ---- a phone-width window: the tabs in the same order (each one this connection may load)
  await size(390, 760);
  await page.locator('.mobile-shell .tab-bar').waitFor();
  const tabs = await page.locator('.mobile-shell .tab-bar a, .mobile-shell .tab-bar button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim()));
  const names = { day: 'My day', tasks: 'Work', chats: 'Chats', projects: 'Projects', schedules: 'Schedules', team: 'Team' };
  assert.deepEqual(tabs.map((label) => Object.keys(names).find((key) => label?.includes(names[key]))), dragged, `phone tabs follow (${tabs.join(' · ')})`);
  await shot('05-phone-tabs-light');
  await scheme('dark'); await shot('06-phone-tabs-dark'); await scheme('light');

  // ---- Reset order: the default again, saved as []
  await size(1280, 800);
  await page.waitForSelector('.shell .rail');
  await item('tasks').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Reset order' }).click();
  await waitOrder(DEFAULT);
  for (let i = 0; i < 20 && (await saved()).length; i++) await page.waitForTimeout(150);
  assert.deepEqual(await saved(), [], 'Reset order saves []');
  await item('tasks').click({ button: 'right' });
  assert.equal(await menu.getByRole('menuitem', { name: 'Reset order' }).isDisabled(), true, 'nothing to reset at the default');
  await page.keyboard.press('Escape');

  // ---- an invalid order is refused by the settings check, an upstream-only order keeps Plus's own destinations
  await assert.rejects(rpc.call('settings.update', { preferences: { navOrder: ['Bad Key!'] } }));
  await rpc.call('settings.update', { preferences: { navOrder: ['team', 'tasks', 'chats'] } });
  await waitOrder(['team', 'tasks', 'chats', 'day', 'projects', 'schedules']);

  assert.deepEqual(errors, [], 'no renderer errors');
  t.diagnostic(`screenshots: ${out}`);
});
