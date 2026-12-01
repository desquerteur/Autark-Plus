import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ComputerService } from '../../../src/runtime/computer/service.ts';
import { HelperRoute } from '../../../src/runtime/computer/helper-route.ts';
import { WindowsHelper } from '../../../src/runtime/computer/helper.ts';
import { WorkforceError } from '../../../src/shared/errors.ts';
import { HELPER_PROTOCOL, type HelperOp } from '../../../src/runtime/computer/protocol.ts';
import { fakeSpawn, testSupervisor } from '../engines/fakes.ts';
import { MemoryLogger } from '../../../src/runtime/system/log.ts';

const log = new MemoryLogger();

test('unwired Windows services never authorize the broker route', async () => {
  for (const services of [undefined, () => ({})]) {
    const service = new ComputerService({ platform: 'win32', host: {}, log, services } as any);
    assert.equal(service.usesSecureWindowsHelper(), true);
    await service.dispose();
  }
  const linux = new ComputerService({ platform: 'linux', host: {}, log } as any);
  assert.equal(linux.usesSecureWindowsHelper(), false);
  await linux.dispose();
});

test('only explicit Trust permits Windows host fallback in a wired runtime', async () => {
  let mode: string | undefined = 'secure';
  let readable = true;
  let hostCalls = 0;
  const unavailable = new WorkforceError('unavailable', 'helper down');
  const service = new ComputerService({
    platform: 'win32', log,
    helper: { running: () => true, dispose: async () => {}, call: async (op: HelperOp) => { if (op !== 'config') throw unavailable; } },
    host: { capture: { screenshot: async () => {
      hostCalls++;
      return { data: Buffer.from([0]), width: 1, height: 1, mime: 'image/jpeg' };
    } } },
    services: () => {
      if (!readable) throw new Error('not wired');
      return { security: { current: () => ({ mode, computer: 'yes' }) } };
    },
  } as any);
  for (mode of ['secure', undefined]) {
    assert.equal(service.usesSecureWindowsHelper(), true);
    await assert.rejects(service.screenshot(), unavailable);
    await assert.rejects(service.preview({}), unavailable);
  }
  readable = false;
  await assert.rejects(service.screenshot(), unavailable);
  assert.equal(hostCalls, 0);
  readable = true;
  mode = 'trust';
  assert.equal((await service.screenshot()).source, 'host');
  await service.preview({});
  assert.equal(hostCalls, 2);
  await service.dispose();
});

test('a Trust response that completes after switching to Secure is discarded', async () => {
  let secure = false;
  const helper = { running: () => true, dispose: async () => {}, call: async () => { secure = true; return 'privileged result'; } };
  const route = new HelperRoute({ platform: 'win32', helper, log, secure: () => secure } as any);
  await assert.rejects(route.client().call('windows'), (error: unknown) => error instanceof WorkforceError && error.code === 'forbidden');
  await route.dispose();
});

test('Trust-to-Secure while the helper starts sends no request on the stale route', async () => {
  let allowed = true;
  const fake = fakeSpawn((call) => setImmediate(() => {
    allowed = false;
    call.child.send({ ready: true, protocol: HELPER_PROTOCOL, pid: 42, dpiAware: true });
  }));
  const helper = new WindowsHelper({ supervisor: testSupervisor(fake.spawn), scriptPath: 'helper.ps1', log, allowRequest: () => allowed });
  await assert.rejects(helper.call('click'), (error: unknown) => error instanceof WorkforceError && error.code === 'forbidden');
  assert.deepEqual(fake.calls[0].child.lines, []);
  await helper.dispose();
});

test('protected desktop errors are mapped to an actionable forbidden refusal', async () => {
  const fake = fakeSpawn((call) => {
    call.child.onLine = (message) => call.child.send({ id: message.id, ok: false, error: { code: 'protected_desktop', message: 'raw helper detail' } });
    setImmediate(() => call.child.send({ ready: true, protocol: HELPER_PROTOCOL, pid: 42, dpiAware: true }));
  });
  const helper = new WindowsHelper({ supervisor: testSupervisor(fake.spawn), scriptPath: 'helper.ps1', log });
  await assert.rejects(helper.call('screenshot'), (error: unknown) => error instanceof WorkforceError && error.code === 'forbidden' && /unlock or confirm directly in Windows/.test(error.message));
  await helper.dispose();
});
