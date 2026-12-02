import assert from 'node:assert/strict'
import test from 'node:test'
import {
  catalogReportPath,
  handleReplacementLog,
} from '../../../../scripts/audit/catalog/helpers.mts'

test('catalog report path uses configured destination or repository default', () => {
  assert.equal(
    catalogReportPath('/repo', {
      VOWEN_CATALOG_CHECK_REPORT: '/tmp/report.json',
    }),
    '/tmp/report.json',
  )
  assert.equal(
    catalogReportPath('/repo', {}),
    '/repo/docs/audit/catalog-checks.json',
  )
})

test('replacement log handler throws unresolved imports and forwards other errors', () => {
  const forwarded: unknown[][] = []
  const handler = (...args: unknown[]) => forwarded.push(args)
  assert.throws(
    () =>
      handleReplacementLog(
        'warn',
        { code: 'UNRESOLVED_IMPORT', message: 'missing' },
        handler,
      ),
    /missing/,
  )
  handleReplacementLog('warn', { code: 'OTHER', message: 'ignored' }, handler)
  assert.deepEqual(forwarded, [])
  const error = { code: 'OTHER', message: 'failed' }
  handleReplacementLog('error', error, handler)
  assert.deepEqual(forwarded, [['error', error]])
})
