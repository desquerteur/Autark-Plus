// Backup Schedules parity: explicit team jobs and successful message history navigation, desktop/phone.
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

test('Schedules backup parity: team owner-pick, duplicate/edit and message history chat links on desktop/phone', { timeout: 180_000 }, async t => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'autark-schedules-parity-'));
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
  const lead = (await rpc.call('agents.list')).find(a => a.template === 'manager');
  const chat = await rpc.call('chats.create', { title: 'Scheduled results', agentIds: [lead.id] });
  const open = async id => {
    await page.evaluate(id => { location.hash = `#/schedules/${id}`; }, id);
    await page.locator('.schedules-detail').waitFor();
  };
  const history = page.locator('[aria-label="History"]');
  for (const width of [1280, 360]) {
    await app.evaluate(({ BrowserWindow }, width) => {
      const win = BrowserWindow.getAllWindows().find(w => w.isVisible());
      win.setMinimumSize(320, 480); win.setSize(width, 820);
    }, width);
    await page.evaluate(() => { location.hash = '#/schedules/new'; });
    const form = page.locator('form.schedule-editor');
    await form.waitFor();
    await form.getByLabel('Agent', { exact: true }).selectOption('team');
    // Selecting Team remains stable across edits to the form (not overwritten by the default-owner effect).
    await form.getByLabel('Title (optional)').fill(`Team inbox ${width}`);
    await form.locator('textarea').fill('Check the team inbox');
    assert.equal(await form.getByLabel('Agent', { exact: true }).inputValue(), 'team');
    await form.getByRole('button', { name: 'Create schedule' }).click();
    await page.waitForFunction(() => /^#\/schedules\/sch_/.test(location.hash));
    const team = (await rpc.call('schedules.list')).find(s => s.title === `Team inbox ${width}`);
    assert.equal(team.ownerId, 'human', 'the routine uses existing createTo(team), not the default agent');
    assert.match(await page.locator('.schedule-sub').innerText(), /Team/);
    if (shots) await page.screenshot({ path: path.join(shots, `team-${width}.png`) });
    await page.getByRole('button', { name: 'Run now' }).click();
    await history.locator('.schedule-run').waitFor();
    // The async team owner pick creates exactly one concrete owned task.
    let task;
    for (let n = 0; n < 100 && !task; n++) {
      task = (await rpc.call('tasks.list', { status: ['open', 'waiting', 'done', 'dropped'] })).find(t => t.title === team.title);
      if (!task) await page.waitForTimeout(100);
    }
    assert.ok(task?.assigneeId, 'team work gets a real owner');
    assert.equal(task.origin.source, `schedule:${team.id}`);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    assert.equal(await form.getByLabel('Agent', { exact: true }).inputValue(), 'team');
    assert.equal(await form.getByLabel('Agent', { exact: true }).isDisabled(), true);
    await form.locator('textarea').fill('Inspect the shared inbox and report blockers');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.schedules-detail').waitFor();
    const edited = (await rpc.call('schedules.list')).find(s => s.id === team.id);
    assert.equal(edited.payload.taskTemplate.title, team.title);
    assert.equal(edited.payload.taskTemplate.notes, 'Inspect the shared inbox and report blockers');
    await page.getByRole('button', { name: 'Duplicate' }).click();
    assert.equal(await form.getByLabel('Agent', { exact: true }).inputValue(), 'team');
    await form.getByRole('radio', { name: 'Reminder', exact: true }).click();
    assert.notEqual(await form.getByLabel('Agent', { exact: true }).inputValue(), 'team', 'reminders stay agent-only');

    const message = await rpc.call('schedules.create', { kind: 'message', body: `Scheduled hello ${width}`, conversationId: chat.id, spec: { everyMs: 3_600_000 } });
    await open(message.id);
    assert.equal(await history.locator('.schedule-run-chat').count(), 0);
    await page.getByRole('button', { name: 'Run now' }).click();
    await history.getByRole('button', { name: 'Open chat' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (shots) await page.screenshot({ path: path.join(shots, `message-history-${width}.png`) });
    await history.getByRole('button', { name: 'Open chat' }).click();
    await page.waitForFunction(id => location.hash === `#/chat/${id}`, chat.id);
    await page.getByText(`Scheduled hello ${width}`, { exact: true }).first().waitFor();
    await open(message.id);
    // Existing routine task navigation still works next to the restored message links.
    const agentJob = await rpc.call('schedules.create', { kind: 'routine', title: `Owned job ${width}`, body: 'Inspect the inbox', agentId: lead.id, spec: { everyMs: 3_600_000 } });
    await open(agentJob.id);
    await page.getByRole('button', { name: 'Run now' }).click();
    await history.locator('.schedule-run-task').waitFor();
    assert.equal(await history.locator('.schedule-run-chat').count(), 0);
    await history.locator('.schedule-run-task').click();
    await page.locator('.tasks-detail').waitFor();
  }
  // A deleted/inaccessible destination is not advertised as a working link in old successful history.
  const old = (await rpc.call('schedules.list')).find(s => s.kind === 'message');
  await rpc.call('chats.delete', { id: chat.id });
  await open(old.id);
  assert.equal(await history.locator('.schedule-run-chat').count(), 0);
  assert.deepEqual(errors, []);
});
