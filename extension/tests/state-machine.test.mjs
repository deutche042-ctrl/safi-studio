import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Event,
  State,
  canTransition,
  isRunning,
  transition,
} from '../shared/state-machine.js';

test('happy path: idle -> starting -> active -> stopping -> idle', () => {
  assert.equal(transition(State.IDLE, Event.START), State.STARTING);
  assert.equal(transition(State.STARTING, Event.READY), State.ACTIVE);
  assert.equal(transition(State.ACTIVE, Event.STOP), State.STOPPING);
  assert.equal(transition(State.STOPPING, Event.STOPPED), State.IDLE);
});

test('fault degrades and can recover without a restart', () => {
  assert.equal(transition(State.ACTIVE, Event.FAULT), State.DEGRADED);
  assert.equal(transition(State.DEGRADED, Event.READY), State.ACTIVE);
  assert.equal(transition(State.STARTING, Event.FAULT), State.DEGRADED);
});

test('terminal failure requires an explicit reset or start', () => {
  assert.equal(transition(State.ACTIVE, Event.FAIL), State.ERROR);
  assert.equal(transition(State.ERROR, Event.RESET), State.IDLE);
  assert.equal(transition(State.ERROR, Event.START), State.STARTING);
  assert.equal(transition(State.ERROR, Event.READY), null);
});

test('stop is idempotent in every state', () => {
  assert.equal(transition(State.IDLE, Event.STOP), State.IDLE);
  assert.equal(transition(State.STOPPING, Event.STOP), State.STOPPING);
  assert.equal(transition(State.ERROR, Event.STOP), State.ERROR);
  assert.equal(transition(State.ERROR, Event.STOPPED), State.IDLE);
});

test('unknown transitions return null', () => {
  assert.equal(transition(State.IDLE, Event.READY), null);
  assert.equal(transition(State.STARTING, Event.START), null);
  assert.equal(transition('bogus', Event.START), null);
  assert.equal(canTransition(State.IDLE, Event.READY), false);
  assert.equal(canTransition(State.IDLE, Event.START), true);
});

test('isRunning covers active and degraded only', () => {
  assert.equal(isRunning(State.ACTIVE), true);
  assert.equal(isRunning(State.DEGRADED), true);
  assert.equal(isRunning(State.STARTING), false);
  assert.equal(isRunning(State.IDLE), false);
  assert.equal(isRunning(State.ERROR), false);
});
