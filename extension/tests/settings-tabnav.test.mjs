import test from 'node:test';
import assert from 'node:assert/strict';

import { createController } from '../shared/controller.js';

function makeRig(options = {}) {
  const envelopes = [];
  const calls = { unmute: 0, close: 0, create: 0, stop: 0, ping: 0 };
  const effects = {
    getTabUrl: async () => options.url ?? 'https://example.com/video',
    unmute: async () => {
      calls.unmute += 1;
    },
    ensureOffscreen: async () => {
      calls.create += 1;
    },
    closeOffscreen: async () => {
      calls.close += 1;
    },
    dispatch: async (envelope) => {
      envelopes.push(envelope);
      const command = envelope.payload.command;
      if (command === 'ping') {
        calls.ping += 1;
        return options.pingFails
          ? { ok: false, code: 'E_TIMEOUT' }
          : { ok: true };
      }
      if (command === 'stop') {
        calls.stop += 1;
        return { ok: true };
      }
      if (command === 'start') {
        return { ok: true, mode: 'processed' };
      }
      if (command === 'set') {
        return { ok: true, strength: envelope.payload.strength };
      }
      if (command === 'diagnostics') {
        return {
          ok: true,
          engineReady: true,
          sampleRate: 48000,
          stats: { overflow: 0, fault: 0 },
          heartbeat: 42,
        };
      }
      return { ok: false, code: 'E_SCHEMA' };
    },
    setInterval: () => 1,
    clearInterval: () => {},
    onState: () => {},
  };
  return { effects, envelopes, calls };
}

test('strength clamps, persists, and rides the start payload', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });

  assert.equal((await controller.setStrength(0.25)).strength, 0.25);
  await controller.start({ tabId: 1, streamId: 's' });
  assert.equal(controller.state, 'active');

  const start = rig.envelopes.find((envelope) => envelope.payload.command === 'start');
  assert.equal(start.payload.strength, 0.25);

  await controller.setStrength(2);
  const set = rig.envelopes.filter((envelope) => envelope.payload.command === 'set').pop();
  assert.equal(set.payload.strength, 1);

  assert.equal((await controller.setStrength('nope')).strength, 1);
  assert.equal((await controller.setStrength(-1)).strength, 0);
  assert.equal(controller.ping().strength, 0);

  await controller.stop();
});

test('strength survives a service-worker restore', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });
  controller.restore({
    state: 'degraded',
    session: 's1',
    tabId: 2,
    seq: 4,
    strength: 0.4,
  });
  assert.equal(controller.ping().strength, 0.4);
  await controller.stop();
});

test('music preserve clamps, persists, and rides the start payload', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });

  assert.equal((await controller.setSettings({ musicPreserve: 0.5 })).musicPreserve, 0.5);
  await controller.start({ tabId: 1, streamId: 's' });
  const start = rig.envelopes.find((envelope) => envelope.payload.command === 'start');
  assert.equal(start.payload.musicPreserve, 0.5);

  assert.equal((await controller.setSettings({ musicPreserve: 5 })).musicPreserve, 1);
  assert.equal((await controller.setSettings({ musicPreserve: 'nope' })).musicPreserve, 0);
  assert.equal(controller.ping().musicPreserve, 0);

  await controller.stop();
});

test('music preserve survives a service-worker restore', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });
  controller.restore({
    state: 'degraded',
    session: 's1',
    tabId: 2,
    seq: 4,
    musicPreserve: 0.75,
  });
  assert.equal(controller.ping().musicPreserve, 0.75);
  await controller.stop();
});

test('tab follow keeps the session on a normal navigation', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });
  await controller.start({ tabId: 5, streamId: 's' });

  const navigation = await controller.onTabNavigated('https://example.com/next');
  assert.equal(navigation.ok, true);
  assert.equal(controller.state, 'active');
  assert.equal(rig.calls.unmute, 0);
  assert.equal(rig.calls.stop, 0);

  await controller.stop();
});

test('tab follow fails open when navigating into a DRM host', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });
  await controller.start({ tabId: 5, streamId: 's' });

  const navigation = await controller.onTabNavigated('https://www.netflix.com/watch/1');
  assert.equal(navigation.ok, false);
  assert.equal(navigation.code, 'E_DRM');
  assert.equal(controller.state, 'idle');
  assert.ok(rig.calls.unmute >= 1);
  assert.equal(rig.calls.stop, 1);
});

test('diagnostics reports local state and offscreen stats', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });

  const idle = await controller.diagnostics();
  assert.equal(idle.ok, true);
  assert.equal(idle.diagnostics.state, 'idle');
  assert.equal(idle.diagnostics.offscreen, undefined);

  await controller.start({ tabId: 9, streamId: 's' });
  const running = await controller.diagnostics();
  assert.equal(running.diagnostics.state, 'active');
  assert.equal(running.diagnostics.offscreen.engineReady, true);
  assert.equal(running.diagnostics.offscreen.sampleRate, 48000);
  assert.equal(running.diagnostics.offscreen.heartbeat, 42);
  assert.equal(running.diagnostics.watchdogActive, true);

  await controller.stop();
});

test('fullscreen is a liveness probe, not a capture reset', async () => {
  const rig = makeRig();
  const controller = createController({ effects: rig.effects });
  await controller.start({ tabId: 5, streamId: 's' });

  const result = await controller.onFullscreen(true);
  assert.equal(result.ok, true);
  assert.equal(result.state, 'active');
  assert.equal(controller.state, 'active');
  assert.ok(rig.calls.ping >= 1);
  assert.equal(rig.calls.unmute, 0);
  assert.equal(rig.calls.stop, 0);

  await controller.stop();
});

test('fullscreen probe fails open when the offscreen stops answering', async () => {
  const rig = makeRig({ pingFails: true });
  const controller = createController({ effects: rig.effects });
  await controller.start({ tabId: 5, streamId: 's' });

  await controller.onFullscreen(true);
  assert.equal(controller.state, 'active');
  await controller.onFullscreen(false);
  assert.equal(controller.state, 'error');
  assert.equal(rig.calls.unmute, 1);
  assert.equal(rig.calls.close, 1);
});
