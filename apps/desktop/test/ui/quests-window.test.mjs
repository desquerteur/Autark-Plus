// #53 wave A: derived quest cards on the real Tasks page, desktop and phone, no schema change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { connect } from '../e2e/lib/runtime-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const executablePath = path.join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');

test('Tasks: derived quests, live checklist, next step and detail without phone overflow', { timeout: 180_000 }, async t => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'autark-quests-'));
  const shots = process.env.SCREENSHOTS && path.resolve(process.env.SCREENSHOTS);
  if (shots) await mkdir(shots, { recursive: true });
  const app = await electron.launch({ executablePath, args: [root], cwd: root,
    env: { ...process.env, WORKFORCE_TEST_DATA: profile, WORKFORCE_FAKE_ENGINE: '1' } });
  let rpc;
  t.after(async () => {
    rpc?.close(); await app.close().catch(() => {});
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForSelector('.shell', { timeout: 60_000 });
  const info = JSON.parse(await readFile(path.join(profile, 'runtime.json'), 'utf8'));
  rpc = await connect(info.port, info.token, 'cli');
  await rpc.call('settings.update', { onboarding: { step: 'done' } });
  const agent = (await rpc.call('agents.list')).find(a => a.id);
  assert.ok(agent);
  const quest = await rpc.call('tasks.create', { title: `Ship the quest ${'long-name-'.repeat(24)}`, to: agent.id });
  const first = await rpc.call('tasks.create', { title: `Inspect C:/${'long-path/'.repeat(24)}`, to: 'human', parentId: quest.id });
  const second = await rpc.call('tasks.create', { title: 'Verify the result', to: 'human', parentId: quest.id });
  const lone = await rpc.call('tasks.create', { title: 'A standalone task', to: agent.id });
  const card = page.locator(`.quest-card[data-task-id="${quest.id}"]`);
  const openWork = () => page.evaluate(() => { location.hash = '#/tasks'; });
  await openWork();
  await card.waitFor();
  assert.match(await card.innerText(), /0\/2/);
  assert.match(await card.innerText(), /Created on/);
  assert.match(await card.locator('.quest-card-next').innerText(), /Inspect C:/);
  assert.equal(await page.locator(`.your-row[data-task-id="${quest.id}"]`).count(), 0, 'no duplicate quest row');
  assert.equal(await page.locator(`.quest-card[data-task-id="${lone.id}"]`).count(), 0, 'lone work is not a quest');

  await rpc.call('tasks.finish', { id: first.id });
  await page.waitForFunction(id => document.querySelector(`.quest-card[data-task-id="${id}"] .quest-card-count`)?.textContent.includes('1/2'), quest.id, { polling: 100 });
  assert.match(await card.locator('.quest-card-next').innerText(), /Verify the result/);
  for (const [name, width, theme] of [['desktop', 1280, 'light'], ['desktop-dark', 1280, 'dark'], ['phone', 360, 'light']]) {
    await app.evaluate(({ BrowserWindow }, width) => {
      const win = BrowserWindow.getAllWindows().find(w => w.isVisible());
      win.setMinimumSize(320, 480); win.setSize(width, 820);
    }, width);
    await page.emulateMedia({ colorScheme: theme });
    await openWork();
    await card.waitFor();
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth, null, { polling: 100 });
    const fits = await card.evaluate(el => el.scrollWidth <= el.clientWidth);
    assert.ok(fits, `${name}: card content fits`);
    assert.ok(await card.locator('.quest-card-state').evaluate(el => el.scrollWidth <= el.clientWidth), `${name}: state is not squeezed by the long title`);
    assert.notEqual(await card.locator('.quest-card-bar > span').evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'progress fill is visible');
    if (shots) await page.screenshot({ path: path.join(shots, `quests-${name}.png`) });
    await card.locator('.quest-card-head').click();
    await page.locator('.tasks-detail').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: detail fits`);
    if (shots) await page.screenshot({ path: path.join(shots, `quests-${name}-detail.png`) });
    await openWork();
    await card.locator('.quest-card-next').click();
    await page.waitForFunction(id => location.hash.includes(id), second.id, { polling: 100 });
    await page.locator('.tasks-detail').waitFor();
    await openWork();
  }
  // Dropped pieces leave the checklist, and the live parent update does not duplicate the card.
  await rpc.call('tasks.finish', { id: second.id, status: 'dropped' });
  await page.waitForFunction(id => document.querySelector(`.quest-card[data-task-id="${id}"] .quest-card-count`)?.textContent.includes('1/1'), quest.id, { polling: 100 });
  assert.equal(await card.count(), 1);
  assert.deepEqual(errors, []);
});
