import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkViteConfig,
  checkViteConfigText,
  runCheckViteConfigCli,
} from '../../../../packages/check/code-is-law/check-vite-config.mts'

test('checkViteConfigText catches fs.strict: false, allowedHosts: true, proxy secure: false, eval devtool, and TLS env bypass', () => {
  const clean = [
    '// strict: false',
    'export default { server: { fs: { strict: true }, proxy: { "/api": { secure: true } } } }',
  ].join('\n')
  assert.deepEqual(checkViteConfigText('vite.config.ts', clean), [])

  const bad = [
    'export default {',
    '  devtool: "eval-cheap-source-map",',
    '  server: { fs: { strict: false }, allowedHosts: true, proxy: { "/api": { secure: false } } },',
    '  env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkViteConfigText('webpack.config.js', bad).map(v => v.rule),
    [
      'bundler-eval-devtool',
      'bundler-fs-strict-disabled',
      'bundler-allowed-hosts-wildcard',
      'bundler-proxy-tls-disabled',
      'bundler-tls-env-disabled',
    ],
  )
})

test('checkViteConfig scans root vite/webpack configs and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-vite-'))
  try {
    assert.equal(checkViteConfig(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'vite.config.ts'), 'export default {}\n')
    assert.equal(runCheckViteConfigCli([], root), 0)
    assert.equal(runCheckViteConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'vite.config.ts'),
      'export default { server: { allowedHosts: true } }\n',
    )
    assert.equal(runCheckViteConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkViteConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-vite-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
