import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCspHeaders,
  checkCspHeadersText,
  runCheckCspHeadersCli,
} from '../../../../packages/check/code-is-law/check-csp-headers.mts'

test('checkCspHeadersText catches unsafe CSP, wildcard CORS+credentials, ALLOWALL frame options, and max-age=0 HSTS', () => {
  const clean = [
    '# headers',
    '/*',
    "  Content-Security-Policy: default-src 'self'",
    '  X-Frame-Options: DENY',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
  ].join('\n')
  assert.deepEqual(checkCspHeadersText('_headers', clean), [])

  const bad = [
    '/app/*',
    "  Content-Security-Policy: script-src 'self' 'unsafe-eval'",
    '  X-Frame-Options: ALLOWALL',
    '  Strict-Transport-Security: max-age=0',
    '/api/*',
    '  Access-Control-Allow-Origin: *',
    '  Access-Control-Allow-Credentials: true',
  ].join('\n')
  assert.deepEqual(
    checkCspHeadersText('_headers', bad).map(v => v.rule),
    [
      'headers-unsafe-csp',
      'headers-insecure-frame-options',
      'headers-disabled-hsts',
      'headers-wildcard-cors-credentials',
    ],
  )
})

test('checkCspHeaders scans _headers files and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-headers-'))
  try {
    assert.equal(checkCspHeaders(root).checkedFiles, 0)
    mkdirSync(path.join(root, 'public'), { recursive: true })
    writeFileSync(
      path.join(root, 'public/_headers'),
      '/*\n  X-Frame-Options: DENY\n',
    )
    assert.equal(runCheckCspHeadersCli([], root), 0)
    assert.equal(runCheckCspHeadersCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '_headers'),
      '/*\n  X-Frame-Options: ALLOWALL\n',
    )
    assert.equal(runCheckCspHeadersCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkCspHeaders().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-csp-headers.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
