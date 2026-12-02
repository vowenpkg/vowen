import assert from 'node:assert/strict'
import test from 'node:test'

import { FALLOW_TOOLS } from '../../../../../.vowen/scripts/mcp/fallow/tools.mts'

test('FALLOW_TOOLS defines read-only analyze and find_duplicates tools without options', () => {
  assert.equal(FALLOW_TOOLS.length, 2)
  assert.deepEqual(
    FALLOW_TOOLS.map(tool => tool.name),
    ['analyze', 'find_duplicates'],
  )

  for (const tool of FALLOW_TOOLS) {
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 0)
    assert.deepEqual(tool.inputSchema, {
      type: 'object',
      properties: {},
      additionalProperties: false,
    })
    assert.deepEqual(tool.annotations, { readOnlyHint: true })
  }

  assert.match(FALLOW_TOOLS[0]!.description, /check:deadcode/u)
  assert.match(FALLOW_TOOLS[1]!.description, /check:duplication/u)
})
