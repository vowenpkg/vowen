import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setupResults } from '../../../../src/vowen/wizard/result.mts'

test('installed files do not imply connected MCP, active hooks, or passing checks', () => {
  const report = setupResults({ filesApplied: true, agent: 'codex' })
  assert.equal(report.filter(line => line.startsWith('✓')).length, 1)
  assert.ok(report.some(line => line.includes('approve its hooks')))
  assert.ok(report.some(line => line.includes('MCP settings')))
})

test('runtime evidence produces explicit success labels', () => {
  assert.deepEqual(
    setupResults({
      filesApplied: true,
      agent: 'codex',
      mcpConnected: true,
      hooksActive: true,
      checksPassed: true,
    }),
    [
      '✓ Setup files installed',
      '✓ MCP connected',
      '✓ Hooks active',
      '✓ Checks passing',
    ],
  )
})

test('setup summary reports pending files and optional agent hooks', () => {
  const result = setupResults({ filesApplied: false, agent: 'codex' })
  assert.ok(result.includes('! Setup files pending'))
  assert.ok(result.some(line => line.includes('open codex')))
  assert.equal(
    result.some(line => line === '✓ Hooks active'),
    false,
  )
})
