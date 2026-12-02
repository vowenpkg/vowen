import assert from 'node:assert/strict'
import test from 'node:test'
import {
  launchSetup,
  setupEntry,
} from '../../../../src/vowen/wizard/launch.mts'

test('wizard launcher selects source and distribution entries', () => {
  assert.match(setupEntry('/workspace/dist'), /dist\/bin\/vowen-setup\.mjs$/)
  assert.match(setupEntry('/workspace'), /src\/vowen\/wizard\/entry\.mts$/)
})

test('wizard launcher reports spawn and child failures', () => {
  assert.throws(
    () => launchSetup([], () => ({ error: new Error('spawn') }) as never),
    /spawn/,
  )
  assert.throws(
    () => launchSetup([], () => ({ status: 1 }) as never),
    /Visual setup failed/,
  )
  assert.equal(
    launchSetup(
      [],
      () => ({ status: 0, output: [null, null, null, 'null'] }) as never,
    ),
    null,
  )
})
