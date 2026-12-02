import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  installChildTeardown,
  teardownChildren,
} from '../../../.vowen/scripts/process/lifecycle.mts'

describe('child teardown lifecycle', () => {
  it('aborts the supplied controller', () => {
    const controller = new AbortController()
    teardownChildren(controller)
    assert.equal(controller.signal.aborted, true)
  })

  it('aborts children and exits with conventional signal statuses', () => {
    const handlers = new Map<string, (...args: unknown[]) => void>()
    const events: string[] = []
    const statuses: number[] = []
    let aborts = 0
    installChildTeardown({
      abort: () => {
        aborts++
      },
      exit: code => {
        statuses.push(code)
      },
      on: (event, handler) => {
        events.push(event)
        handlers.set(event, handler)
      },
    })

    assert.deepEqual(events, ['SIGINT', 'SIGTERM', 'exit'])
    handlers.get('SIGINT')?.()
    handlers.get('SIGTERM')?.()
    handlers.get('exit')?.()
    assert.equal(aborts, 3)
    assert.deepEqual(statuses, [130, 143])
  })

  it('installs only once on the real process path', () => {
    const events: string[] = []
    const deps = {
      abort: () => {},
      exit: () => {},
      on: (event: string) => {
        events.push(event)
      },
    }
    installChildTeardown(deps)
    assert.deepEqual(events, ['SIGINT', 'SIGTERM', 'exit'])
    events.length = 0
    installChildTeardown()
    installChildTeardown()
    assert.deepEqual(events, [])
  })
})
