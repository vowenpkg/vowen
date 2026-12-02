import assert from 'node:assert/strict'
import test from 'node:test'

import type { VowenScriptRunner } from '../../../../../.vowen/scripts/mcp/vowen/util.mts'
import * as utilModule from '../../../../../.vowen/scripts/mcp/vowen/util.mts'

test('util module exposes only type definitions at runtime and VowenScriptRunner contract works', async () => {
  assert.deepEqual(Object.keys(utilModule), [])

  const calls: Array<{ script: string; args?: string[] | undefined }> = []
  const runner: VowenScriptRunner = async (script, args) => {
    calls.push({ script, args })
    return {
      content: [{ type: 'text', text: `${script}:${args?.join(',') ?? ''}` }],
    }
  }

  const first = await runner('check.mts')
  const second = await runner('lint.mts', ['--fix'])

  assert.deepEqual(first, {
    content: [{ type: 'text', text: 'check.mts:' }],
  })
  assert.deepEqual(second, {
    content: [{ type: 'text', text: 'lint.mts:--fix' }],
  })
  assert.deepEqual(calls, [
    { script: 'check.mts', args: undefined },
    { script: 'lint.mts', args: ['--fix'] },
  ])
})
