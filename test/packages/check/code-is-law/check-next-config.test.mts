import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkNextConfig,
  checkNextConfigText,
  runCheckNextConfigCli,
} from '../../../../packages/check/code-is-law/check-next-config.mts'

test('checkNextConfigText catches ignoreBuildErrors, ignoreDuringBuilds, unguarded SVG, wildcard hostnames, and poweredByHeader', () => {
  const clean = [
    '// poweredByHeader: true',
    'export default {',
    '  poweredByHeader: false,',
    '  images: { dangerouslyAllowSVG: true, contentSecurityPolicy: "default-src \'self\'" },',
    '}',
  ].join('\n')
  assert.deepEqual(checkNextConfigText('next.config.mjs', clean), [])

  const bad = [
    'export default {',
    '  poweredByHeader: true,',
    '  typescript: { ignoreBuildErrors: true },',
    '  eslint: { ignoreDuringBuilds: true },',
    '  images: { dangerouslyAllowSVG: true, remotePatterns: [{ hostname: "**" }] },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkNextConfigText('next.config.ts', bad).map(v => v.rule),
    [
      'next-powered-by-header',
      'next-ignore-ts-errors',
      'next-ignore-eslint-errors',
      'next-unsafe-svg-images',
      'next-wildcard-image-hostname',
    ],
  )
})

test('checkNextConfig scans next.config.* and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-next-'))
  try {
    assert.equal(checkNextConfig(root).checkedFiles, 0)
    writeFileSync(
      path.join(root, 'next.config.mjs'),
      'export default { poweredByHeader: false }\n',
    )
    assert.equal(runCheckNextConfigCli([], root), 0)
    assert.equal(runCheckNextConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'next.config.mjs'),
      'export default { poweredByHeader: true }\n',
    )
    assert.equal(runCheckNextConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkNextConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-next-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
