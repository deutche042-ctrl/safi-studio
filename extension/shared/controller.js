/*
 * Control-plane policy, decoupled from chrome.* so Node can fault-inject it.
 * Background is a thin adapter; tests drive this module directly.
 */
import { ERRORS, makeEnvelope, validateEnvelope } from './protocol.js';
import { Event, State, isRunning, transition } from './state-machine.js';

export const DRM_HOSTS = Object.freeze([
  'netflix.com',
  'primevideo.com',
  'disneyplus.com',
  'hulu.com',
  'max.com',
  'hbomax.com',
  'spotify.com',
  'music.apple.com',
  'tv.apple.com',
]);

export function isDrmUrl(url) {
  try {
    const host = new URL(url).hostname;
    return DRM_HOSTS.some((drm) => host === drm || host.endsWith(`.${drm}`));
  } catch {
    return false;
  }
}

export function createController({ effects, config = {} }) {
  const watchdogMs = config.watchdogMs ?? 1000;
  const watchdogMaxMisses = config.watchdogMaxMisses ?? 2;

  let state = State.IDLE;
  let session = null;
  let tabId = null;
  let seq = 0;
  let sessionCounter = 0;
  let watchdogId = null;
  let watchdogMisses = 0;
  let watchdogBusy = false;
  let strength = 1.0;
  let profile = 0;
  let ducking = 1.0;
  let musicPreserve = 0.0;

  function snapshot() {
    return { state, session, tabId, seq, strength, profile, ducking, musicPreserve };
  }

  function normalizeStrength(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      return 1.0;
    }
    return number < 0 ? 0 : number > 1 ? 1 : number;
  }

  function normalizeProfile(value) {
    const number = Number(value);
    return number === 1 || number === 2 ? number : 0;
  }

  function normalizeDucking(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      return 1.0;
    }
    return number < 0.1 ? 0.1 : number > 1 ? 1 : number;
  }

  function normalizeMusicPreserve(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      return 0.0;
    }
    return number < 0 ? 0 : number > 1 ? 1 : number;
  }

  function publish() {
    effects.onState?.(snapshot());
  }

  function advance(event) {
    const next = transition(state, event);
    if (next !== null) {
      state = next;
    }
    publish();
    return state;
  }

  async function dispatch(command, payload = {}) {
    const envelope = makeEnvelope({
      session,
      seq: seq++,
      type: 'cmd',
      payload: { command, ...payload },
    });
    if (!validateEnvelope(envelope).ok) {
      return { ok: false, code: ERRORS.E_SCHEMA };
    }
    try {
      return await effects.dispatch(envelope);
    } catch {
      return { ok: false, code: ERRORS.E_OFFSCREEN };
    }
  }

  async function safeUnmute() {
    if (!Number.isInteger(tabId) || tabId < 0) {
      return;
    }
    try {
      await effects.unmute(tabId);
    } catch {
      /* tab may be gone; unmute is idempotent and best-effort. */
    }
  }

  async function safeClose() {
    try {
      await effects.closeOffscreen();
    } catch {
      /* already closed */
    }
  }

  function stopWatchdog() {
    if (watchdogId !== null) {
      try {
        effects.clearInterval?.(watchdogId);
      } catch {
        /* ignore */
      }
      watchdogId = null;
    }
    watchdogMisses = 0;
  }

  function startWatchdog() {
    stopWatchdog();
    if (typeof effects.setInterval !== 'function') {
      return;
    }
    watchdogId = effects.setInterval(() => {
      void watchdogTick();
    }, watchdogMs);
  }

  async function failOpen(code) {
    stopWatchdog();
    await safeClose();
    await safeUnmute();
    advance(Event.FAIL);
    return { ok: false, code, state };
  }

  async function watchdogTick() {
    if (watchdogBusy || !isRunning(state)) {
      return;
    }
    watchdogBusy = true;
    let ok = false;
    try {
      const response = await dispatch('ping');
      ok = response?.ok === true;
    } catch {
      ok = false;
    }
    watchdogBusy = false;

    if (ok) {
      watchdogMisses = 0;
      return;
    }
    watchdogMisses += 1;
    if (watchdogMisses >= watchdogMaxMisses) {
      await failOpen(ERRORS.E_OFFSCREEN);
    }
  }

  async function start(request = {}) {
    if (state === State.STARTING || isRunning(state)) {
      return { ok: false, code: ERRORS.E_BUSY, state };
    }
    const requestedTab = Number(request.tabId);
    if (!Number.isInteger(requestedTab) || requestedTab < 0 ||
        typeof request.streamId !== 'string' || request.streamId.length === 0) {
      return { ok: false, code: ERRORS.E_SCHEMA, state };
    }

    let url = null;
    try {
      url = await effects.getTabUrl(requestedTab);
    } catch {
      return { ok: false, code: ERRORS.E_TAB_CLOSED, state };
    }
    if (isDrmUrl(url)) {
      return { ok: false, code: ERRORS.E_DRM, state };
    }

    tabId = requestedTab;
    session = `s${++sessionCounter}-${Date.now().toString(36)}`;
    seq = 0;
    advance(Event.START);

    try {
      await effects.ensureOffscreen();
      const response = await dispatch('start', {
        tabId,
        streamId: request.streamId,
        strength,
        profile,
        ducking,
        musicPreserve,
      });
      if (response?.ok && response.mode === 'processed') {
        advance(Event.READY);
        startWatchdog();
        return { ok: true, state, session, mode: 'processed' };
      }
      if (response?.ok) {
        /* Audio flows unprocessed through the offscreen graph: degraded, but
           the tab stays muted so it does not play twice. */
        advance(Event.FAULT);
        startWatchdog();
        return { ok: true, state, session, mode: response.mode ?? 'unknown' };
      }
      const code = response?.code ?? ERRORS.E_ENGINE;
      await safeClose();
      await safeUnmute();
      advance(Event.FAIL);
      return { ok: false, code, state };
    } catch (error) {
      await safeClose();
      await safeUnmute();
      advance(Event.FAIL);
      return {
        ok: false,
        code: error?.code ?? ERRORS.E_OFFSCREEN,
        state,
        message: String(error?.message ?? error),
      };
    }
  }

  async function stop() {
    stopWatchdog();
    if (state === State.IDLE) {
      return { ok: true, state };
    }
    advance(Event.STOP);
    await dispatch('stop');
    await safeUnmute();
    await safeClose();
    advance(Event.STOPPED);
    session = null;
    tabId = null;
    publish();
    return { ok: true, state };
  }

  function onFault(code) {
    if (!isRunning(state)) {
      return { ok: true, state };
    }
    /* Offscreen already fell back to direct passthrough, so the tab must stay
       muted; the watchdog keeps supervising the offscreen document. */
    advance(Event.FAULT);
    return { ok: true, state, code };
  }

  function ping() {
    return { ok: true, state, session, strength, profile, ducking, musicPreserve };
  }

  async function setSettings(values = {}) {
    if (values.strength !== undefined) {
      strength = normalizeStrength(values.strength);
    }
    if (values.profile !== undefined) {
      profile = normalizeProfile(values.profile);
    }
    if (values.ducking !== undefined) {
      ducking = normalizeDucking(values.ducking);
    }
    if (values.musicPreserve !== undefined) {
      musicPreserve = normalizeMusicPreserve(values.musicPreserve);
    }
    publish();
    if (isRunning(state)) {
      await dispatch('set', { strength, profile, ducking, musicPreserve });
    }
    return { ok: true, strength, profile, ducking, musicPreserve };
  }

  async function setStrength(value) {
    return setSettings({ strength: value });
  }

  /* Tab follow: SPA/full navigations keep the same tabCapture stream, so the
   * session continues. Only a navigation to a DRM host forces fail-open. */
  async function onTabNavigated(url) {
    if (!isRunning(state)) {
      return { ok: true, state };
    }
    if (isDrmUrl(url)) {
      await stop();
      return { ok: false, code: ERRORS.E_DRM, state };
    }
    return { ok: true, state };
  }

  async function diagnostics() {
    const base = {
      state,
      session,
      tabId,
      seq,
      strength,
      watchdogActive: watchdogId !== null,
      watchdogMisses,
    };
    if (!isRunning(state)) {
      return { ok: true, diagnostics: base };
    }
    const remote = await dispatch('diagnostics');
    return { ok: true, diagnostics: { ...base, offscreen: remote } };
  }

  /* The page fullscreen hook is only a liveness probe; the audio graph is
   * independent of the page layout. */
  async function onFullscreen(active) {
    if (!isRunning(state)) {
      return { ok: true, state, active: Boolean(active) };
    }
    await watchdogTick();
    return { ok: true, state, active: Boolean(active) };
  }

  function restore(saved) {
    if (!saved || typeof saved.state !== 'string') {
      return;
    }
    session = typeof saved.session === 'string' ? saved.session : null;
    tabId = Number.isInteger(saved.tabId) ? saved.tabId : null;
    seq = Number.isInteger(saved.seq) ? saved.seq : 0;
    strength = normalizeStrength(saved.strength);
    profile = normalizeProfile(saved.profile);
    ducking = normalizeDucking(saved.ducking);
    musicPreserve = normalizeMusicPreserve(saved.musicPreserve);
    const known = Object.values(State);
    state = known.includes(saved.state) ? saved.state : State.IDLE;
    if (state === State.ACTIVE) {
      state = State.DEGRADED;
    }
    if (isRunning(state)) {
      startWatchdog();
    }
    publish();
  }

  return {
    start,
    stop,
    onFault,
    ping,
    restore,
    setStrength,
    setSettings,
    onTabNavigated,
    onFullscreen,
    diagnostics,
    get state() {
      return state;
    },
    get session() {
      return session;
    },
    get tabId() {
      return tabId;
    },
    _watchdogTick: watchdogTick,
  };
}
