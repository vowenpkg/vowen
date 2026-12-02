import test from 'node:test'
import assert from 'node:assert/strict'
import { unreachableModules } from '../plugins/unreachable.mts'
import { build } from './build-fixture.mts'
test('dead assertions disappear and reachable assertions fail the build', async () => {
  const create = () =>
    unreachableModules({
      optional: { reason: 'disabled feature', exports: ['default'] },
    })
  const result = await build(
    `import fn from 'optional'; if(false) fn(); export const answer = 'ok'`,
    [create()],
  )
  const executed = await import(
    'data:text/javascript;base64,' +
      Buffer.from(result.output[0].code).toString('base64')
  )
  assert.equal(executed.answer, 'ok')
  await assert.rejects(
    build(`import fn from 'optional'; fn()`, [create()]),
    /Unreachable assertion failed/,
  )
})
