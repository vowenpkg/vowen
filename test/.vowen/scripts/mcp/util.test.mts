import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { envWithNodeOnPath } from '../../../../.vowen/scripts/mcp/util.mts'

test('envWithNodeOnPath prepends the running node directory to PATH', () => {
  const nodeDir = path.dirname(process.execPath)
  const original = { FOO: 'bar', PATH: '/usr/bin:/bin' }
  const next = envWithNodeOnPath(original)

  assert.equal(next['FOO'], 'bar')
  assert.equal(next['PATH'], `${nodeDir}${path.delimiter}/usr/bin:/bin`)
  assert.equal(original.PATH, '/usr/bin:/bin')
})

test('envWithNodeOnPath sets PATH when missing or empty', () => {
  const nodeDir = path.dirname(process.execPath)

  assert.equal(envWithNodeOnPath({})['PATH'], nodeDir)
  assert.equal(envWithNodeOnPath({ PATH: '' })['PATH'], nodeDir)
  assert.equal(envWithNodeOnPath({ PATH: undefined })['PATH'], nodeDir)
})

test('envWithNodeOnPath defaults to process.env', () => {
  const nodeDir = path.dirname(process.execPath)
  const next = envWithNodeOnPath()
  const pathValue = next['PATH'] ?? ''

  assert.ok(pathValue.startsWith(nodeDir))
})
