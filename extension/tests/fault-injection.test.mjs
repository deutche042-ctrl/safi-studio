import test from 'node:test';
import assert from 'node:assert/strict';

import { createController, isDrmUrl } from '../shared/controller.js';

const SCENARIOS = [
  { name: 'processed', expect: 'active', alive: true, unmute: false },
  { name: 'passthrough', expect: 'degraded', alive: true, unmute: false },
  { name: 'drm', expect: 'idle', alive: false, unmute: false },
  { name: 'tab_closed', expect: 'idle', alive: false, unmute: false },
  { name: 'create_fail', expect: 'error', alive: false, unmute: true },
  { name: 'cmd_timeout', expect: 'error', alive: false, unmute: true },
  { name: 'cmd_fault', expect: 'error', alive: false, unmute: true },
  { name: 'fault_event', expect: 'degraded', alive: true, unmute: false },
  { name: 'watchdog_fail', expect: 'error', alive: false, unmute: true },
  { name: 'stop_after', expect: 'idle', alive: true, unmute: true },
];

function makeRig(scenario) {
  const calls = { unmute: 0, close: 0, create: 0, ping: 0, start: 0, stop: 0 };
  let intervalFn = null;

  const effects = {
    getTabUrl: async () => {
      if (scenario === 'tab_closed') {
        throw new Error('tab gone');
      }
      return scenario === 'drm'
        ? 'https://www.netflix.com/watch/1'
        : 'https://example.com/video';
    },
    unmute: async () => {
      calls.unmute += 1;
    },
    ensureOffscreen: async () => {
      calls.create += 1;
      if (scenario === 'create_fail') {
        throw new Error('offscreen create failed');
      }
    },
    closeOffscreen: async () => {
      calls.close += 1;
    },
    dispatch: async (envelope) => {
      const command = envelope?.payload?.command;
      if (command === 'ping') {
        calls.ping += 1;
        return scenario === 'watchdog_fail'
          ? { ok: false, code: 'E_TIMEOUT' }
          : { ok: true };
      }
      if (command === 'start') {
        calls.start += 1;
        if (scenario === 'cmd_timeout') {
          return { ok: false, code: 'E_TIMEOUT' };
        }
        if (scenario === 'cmd_fault') {
          return { ok: false, code: 'E_ENGINE' };
        }
        if (scenario === 'passthrough') {
          return { ok: true, mode: 'passthrough' };
        }
        return { ok: true, mode: 'processed' };
      }
      if (command === 'stop') {
        calls.stop += 1;
        return { ok: true };
      }
      return { ok: false, code: 'E_SCHEMA' };
    },
    setInterval: (fn) => {
      intervalFn = fn;
      return 1;
    },
    clearInterval: () => {
      intervalFn = null;
    },
    onState: () => {},
  };

  return { effects, calls, getInterval: () => intervalFn };
}

test('DRM host suffix matching', () => {
  assert.equal(isDrmUrl('https://www.netflix.com/watch/1'), true);
  assert.equal(isDrmUrl('https://netflix.com'), true);
  assert.equal(isDrmUrl('https://example.com/netflix.com'), false);
  assert.equal(isDrmUrl('not a url'), false);
});

test('500 fault injections never leave a silent tab', async () => {
  let silent = 0;
  let injections = 0;
  let unmutes = 0;

  for (let i = 0; i < 500; i += 1) {
    const scenario = SCENARIOS[i % SCENARIOS.length].name;
    const spec = SCENARIOS[i % SCENARIOS.length];
    const rig = makeRig(scenario);
    const controller = createController({ effects: rig.effects });

    const started = await controller.start({ tabId: 7, streamId: 'stream-1' });
    injections += 1;

    if (scenario === 'fault_event') {
      controller.onFault('E_ENGINE');
    } else if (scenario === 'watchdog_fail') {
      await controller._watchdogTick();
      await controller._watchdogTick();
    } else if (scenario === 'stop_after') {
      await controller.stop();
    }

    assert.equal(typeof started.ok, 'boolean');
    assert.equal(controller.state, spec.expect, `scenario ${scenario} state`);

    /* A tab is silent only if it was captured, the audio path is dead, and
       nothing unmuted it. Degraded means audio still flows via the offscreen
       passthrough, so no unmute is expected there. */
    const captured = ['processed', 'passthrough', 'cmd_timeout', 'cmd_fault',
      'fault_event', 'watchdog_fail', 'stop_after'].includes(scenario);
    if (captured && !spec.alive && controller.state !== 'idle' &&
        rig.calls.unmute === 0) {
      silent += 1;
    }

    if (spec.unmute) {
      assert.ok(rig.calls.unmute >= 1, `scenario ${scenario} must unmute`);
    } else {
      assert.equal(rig.calls.unmute, 0, `scenario ${scenario} must not unmute`);
    }
    unmutes += rig.calls.unmute;

    await controller.stop();
    assert.equal(controller.state, 'idle', `scenario ${scenario} stops to idle`);
  }

  assert.equal(injections, 500);
  assert.equal(silent, 0);
  assert.ok(unmutes > 0);
});

test('watchdog fails open after two missed pings', async () => {
  const rig = makeRig('watchdog_fail');
  const controller = createController({
    effects: rig.effects,
    config: { watchdogMaxMisses: 2 },
  });
  await controller.start({ tabId: 3, streamId: 's' });
  assert.equal(controller.state, 'active');

  await controller._watchdogTick();
  assert.equal(controller.state, 'active');
  await controller._watchdogTick();
  assert.equal(controller.state, 'error');
  assert.equal(rig.calls.unmute, 1);
  assert.equal(rig.calls.close, 1);

  await controller._watchdogTick();
  assert.equal(controller.state, 'error');
  assert.equal(rig.calls.unmute, 1);
});

test('watchdog keeps the session when pings succeed', async () => {
  const rig = makeRig('processed');
  const controller = createController({ effects: rig.effects });
  await controller.start({ tabId: 3, streamId: 's' });
  for (let i = 0; i < 50; i += 1) {
    await controller._watchdogTick();
  }
  assert.equal(controller.state, 'active');
  assert.equal(rig.calls.unmute, 0);
});

test('500 start/stop cycles return to idle', async () => {
  for (let i = 0; i < 500; i += 1) {
    const rig = makeRig('processed');
    const controller = createController({ effects: rig.effects });
    const started = await controller.start({ tabId: 1, streamId: 's' });
    assert.equal(started.ok, true);
    assert.equal(controller.state, 'active');
    await controller.stop();
    assert.equal(controller.state, 'idle');
  }
});
