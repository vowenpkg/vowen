import assert from 'node:assert/strict'
import test from 'node:test'
import { createStateMachine } from '../../src/vowen/state-machine.mts'

const STATE = Object.freeze({
  IDLE: 'idle',
  RUNNING: 'running',
  DONE: 'done',
})

const TRANSITIONS = Object.freeze({
  [STATE.IDLE]: Object.freeze([STATE.RUNNING]),
  [STATE.RUNNING]: Object.freeze([STATE.DONE]),
  [STATE.DONE]: Object.freeze([]),
})

test('createStateMachine enforces declared transitions and rejects illegal ones', () => {
  const machine = createStateMachine(STATE.IDLE, TRANSITIONS)
  assert.equal(machine.current(), STATE.IDLE)
  assert.equal(machine.canTransition(STATE.RUNNING), true)
  assert.equal(machine.canTransition(STATE.DONE), false)

  assert.equal(machine.transition(STATE.DONE), false)
  assert.equal(machine.current(), STATE.IDLE)

  assert.equal(machine.transition(STATE.RUNNING), true)
  assert.equal(machine.current(), STATE.RUNNING)

  assert.equal(machine.transition(STATE.DONE), true)
  assert.equal(machine.current(), STATE.DONE)
  assert.equal(machine.canTransition(STATE.IDLE), false)
  assert.equal(machine.transition(STATE.IDLE), false)
})

test('createStateMachine handles unknown states safely', () => {
  const machine = createStateMachine('unknown', TRANSITIONS)
  assert.equal(machine.canTransition(STATE.RUNNING), false)
  assert.equal(machine.transition(STATE.RUNNING), false)
  assert.equal(machine.current(), 'unknown')
})
