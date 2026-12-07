/*
 * Session state machine: idle -> starting -> active -> degraded -> stopping.
 * Pure module: no chrome.* calls.
 */
export const State = Object.freeze({
  IDLE: 'idle',
  STARTING: 'starting',
  ACTIVE: 'active',
  DEGRADED: 'degraded',
  STOPPING: 'stopping',
  ERROR: 'error',
});

export const Event = Object.freeze({
  START: 'start',
  READY: 'ready',
  FAULT: 'fault',
  FAIL: 'fail',
  STOP: 'stop',
  STOPPED: 'stopped',
  RESET: 'reset',
});

const TABLE = Object.freeze({
  [State.IDLE]: Object.freeze({
    [Event.START]: State.STARTING,
    [Event.STOP]: State.IDLE,
  }),
  [State.STARTING]: Object.freeze({
    [Event.READY]: State.ACTIVE,
    [Event.FAULT]: State.DEGRADED,
    [Event.FAIL]: State.ERROR,
    [Event.STOP]: State.STOPPING,
  }),
  [State.ACTIVE]: Object.freeze({
    [Event.FAULT]: State.DEGRADED,
    [Event.FAIL]: State.ERROR,
    [Event.STOP]: State.STOPPING,
  }),
  [State.DEGRADED]: Object.freeze({
    [Event.READY]: State.ACTIVE,
    [Event.FAULT]: State.DEGRADED,
    [Event.FAIL]: State.ERROR,
    [Event.STOP]: State.STOPPING,
    [Event.START]: State.STARTING,
  }),
  [State.STOPPING]: Object.freeze({
    [Event.STOPPED]: State.IDLE,
    [Event.FAIL]: State.ERROR,
    [Event.STOP]: State.STOPPING,
  }),
  [State.ERROR]: Object.freeze({
    [Event.RESET]: State.IDLE,
    [Event.START]: State.STARTING,
    [Event.STOP]: State.ERROR,
    [Event.STOPPED]: State.IDLE,
  }),
});

export function transition(state, event) {
  const row = TABLE[state];
  if (row === undefined) {
    return null;
  }
  const next = row[event];
  return next === undefined ? null : next;
}

export function canTransition(state, event) {
  return transition(state, event) !== null;
}

export function isRunning(state) {
  return state === State.ACTIVE || state === State.DEGRADED;
}
