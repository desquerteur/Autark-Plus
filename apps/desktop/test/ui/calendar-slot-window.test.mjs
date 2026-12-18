// #53: place a real to-do without changing its due date, then open it with a mouse or a separate finger tap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { connect } from '../e2e/lib/runtime-client.mjs';
const root = path.resolve(import.meta.dirname, '../..');
const binary = process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
const shots = process.env.SCREENSHOTS;
for (const width of [1280, 360]) test('Place existing task and open its block at ' + width, {timeout: 150000}, async t => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'autark-53-slot-'));
  let rpc, app;
  t.after(async () => {
    rpc?.close();
    await app?.close();
    await rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:300});
  });
  if (shots) await mkdir(shots, { recursive: true });
  app = await electron.launch({executablePath:path.join(root, 'node_modules/electron/dist', binary),
    args:[root], cwd:root, env:{...process.env, WORKFORCE_TEST_DATA:profile, WORKFORCE_FAKE_ENGINE:'1'}});
  const page = await app.firstWindow();
  await page.waitForSelector('.shell', {timeout:60000});
  const info = JSON.parse(await readFile(path.join(profile, 'runtime.json'), 'utf8'));
  rpc = await connect(info.port, info.token, 'cli');
  await rpc.call('settings.update', {onboarding:{step:'done'}});
  await app.evaluate(({BrowserWindow}, w) => {
    const win = BrowserWindow.getAllWindows().find(win => win.isVisible());
    win.setMinimumSize(320,480);
    win.setSize(w,820);
  }, width);
  await page.evaluate(() => { location.hash = '#/day'; });
  const view = page.locator(width === 360 ? '.mobile-shell .day-view' : '.day-view');
  const title = 'Review the print proof';
  const shot = name => shots && page.screenshot({ path: path.join(shots, 'calendar-' + width + '-' + name + '.png') });
  const input = view.locator('.day-input-field');
  await input.fill(title);
  if (width === 360) await view.locator('.day-input').getByRole('button',{name:'Add',exact:true}).click();
  else await input.press('Enter');
  await view.locator('.todo-item', {hasText:title}).waitFor();
  const matches = async () => (await rpc.call('todos.list', {limit:200})).filter(task=>task.title===title);
  const [before] = await matches();
  assert.ok(before?.id);
  if (width === 360) await view.locator('.day-switch').getByRole('tab',{name:'Calendar'}).click();
  const stop = view.locator('.day-cal-grid .day-cal-stop[data-hour="14"]');
  await stop.focus();
  await stop.press('Enter');
  const place = view.locator('.day-slot').getByRole('button',{name:'Place an existing to-do'});
  await place.scrollIntoViewIfNeeded();
  await shot('slot');
  await place.click();
  const choices = page.getByRole('radiogroup', {name:'Place an existing to-do'});
  await choices.getByText(title,{exact:true}).click();
  assert.equal(await choices.locator('input:checked').inputValue(), before.id);
  await shot('confirmation');
  await page.getByRole('button',{name:'Place here',exact:true}).click();
  const block = view.locator('.day-block-open[aria-label^="Review the print proof"]');
  await block.waitFor();
  assert.match(await block.getAttribute('aria-label'), /14:00/);
  const after = await matches();
  assert.equal(after.length,1);
  assert.equal(after[0].id,before.id);
  assert.equal(after[0].dueAt,before.dueAt);
  const open = page.locator('.menu').getByText('Open task',{exact:true});
  // The bottom sheet can cover the original touch point. Count actual activations,
  // not merely menu visibility: an unintended action could also reopen a menu.
  await page.evaluate(() => {
    window.menuClicks = [];
    document.addEventListener('click', event => {
      const item = event.target.closest?.('.menu-item');
      if (item) window.menuClicks.push(item.textContent.trim());
    }, true);
  });
  const clicks = () => page.evaluate(() => window.menuClicks);
  if (width === 360) {
    const cdp = await page.context().newCDPSession(page);
    const down = async locator => {
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      assert.ok(box);
      const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    };
    const up = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    try {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await down(block);
      try { await open.waitFor({ timeout: 5000 }); }
      finally { await up(); }
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await shot('released');
      assert.deepEqual(await clicks(), [], 'lifting the original finger must not choose a menu item');
      assert.equal(await open.isVisible(), true, 'the menu stays open after release');
      assert.equal(await page.locator('.day-block-popover').count(), 0, 'no competing block popup');
      assert.equal(await block.getAttribute('aria-expanded'), 'false');
      // No intervening pointerdown: a cancelled compatibility click must not
      // leave the next keyboard activation looking like the old long press.
      await page.keyboard.press('Escape');
      await open.waitFor({ state: 'hidden', timeout: 3000 });
      await block.focus();
      await page.keyboard.press('Enter');
      await page.locator('.day-block-popover').waitFor({ timeout: 3000 });
      assert.equal(await block.getAttribute('aria-expanded'), 'true', 'the first Enter opens the block');
      await page.keyboard.press('Escape');
      await page.locator('.day-block-popover').waitFor({ state: 'hidden', timeout: 3000 });
      await down(block);
      try { await open.waitFor({ timeout: 5000 }); }
      finally { await up(); }
      assert.deepEqual(await clicks(), []);
      await down(open);
      await up();
    } finally { await cdp.detach(); }
  } else {
    await block.click({ button: 'right' });
    await open.waitFor();
    await shot('menu');
    assert.deepEqual(await clicks(), []);
    await open.click();
  }
  await page.locator('.tasks-detail .task-detail').waitFor();
  assert.ok(page.url().includes(before.id), 'the original task opens');
  assert.deepEqual(await clicks(), ['Open task'], 'one deliberate selection');
  await shot('detail');
});
