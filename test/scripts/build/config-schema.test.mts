import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import test from 'node:test'

import {
  CONFIG_SCHEMA_REL,
  CONFIG_VALIDATOR_REL,
  verifyConfigSchema,
} from '../../../scripts/build/config-schema.mts'

test('verifyConfigSchema validates the committed Vowen config schema validator', async () => {
  const result = await verifyConfigSchema()
  assert.equal(result.ok, true, result.report)
  assert.equal(result.mode, 'verify')
  assert.equal(result.schemaFile, CONFIG_SCHEMA_REL)
  assert.equal(result.moduleFile, CONFIG_VALIDATOR_REL)
})

test('config-schema CLI supports --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['scripts/build/config-schema.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /config\.validator\.mts/u)
})
