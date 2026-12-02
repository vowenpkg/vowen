import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkConfigSecurity,
  checkExternalToolsText,
  checkFetchAllowlistText,
  runCheckConfigSecurityCli,
} from '../../../../packages/check/code-is-law/check-config-security.mts'

test('checkFetchAllowlistText validates JSON, broad wildcards, plaintext http, and reasons', () => {
  assert.deepEqual(
    checkFetchAllowlistText('{bad').map(v => v.rule),
    ['config-invalid-json'],
  )
  assert.deepEqual(
    checkFetchAllowlistText('[]').map(v => v.rule),
    ['config-invalid-json'],
  )
  assert.deepEqual(
    checkFetchAllowlistText(
      JSON.stringify({
        allowDomains: ['*.githubusercontent.com', 'api.github.com'],
        hosts: [
          'ignored',
          { host: 'api.github.com', reason: 'GitHub API access' },
        ],
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkFetchAllowlistText(
      JSON.stringify({
        allowDomains: ['*', '*.com', 'http://insecure.example'],
        hosts: [{ host: 'api.example.com', reason: '' }, { host: '' }],
      }),
    ).map(v => v.rule),
    [
      'allowlist-broad-wildcard',
      'allowlist-broad-wildcard',
      'allowlist-plaintext-http',
      'allowlist-missing-reason',
      'allowlist-missing-reason',
    ],
  )
})

test('checkExternalToolsText validates JSON, latest versions, and plaintext URLs', () => {
  assert.deepEqual(
    checkExternalToolsText('{bad').map(v => v.rule),
    ['config-invalid-json'],
  )
  assert.deepEqual(
    checkExternalToolsText('[]').map(v => v.rule),
    ['config-invalid-json'],
  )
  assert.deepEqual(
    checkExternalToolsText(
      JSON.stringify({
        tools: {
          cmake: { version: '4.4.4', url: 'https://cmake.org' },
          ignored: 'bad',
        },
      }),
    ),
    [],
  )
  assert.deepEqual(
    checkExternalToolsText(
      JSON.stringify({
        tools: {
          badtool: { version: 'latest', url: 'http://evil.example/bin' },
        },
      }),
    ).map(v => v.rule),
    ['external-tool-latest-version', 'external-tool-plaintext-url'],
  )
})

test('checkConfigSecurity runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cfgsec-'))
  try {
    assert.equal(runCheckConfigSecurityCli([], root), 0)

    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/fetch-allowlist.json'),
      JSON.stringify({ allowDomains: ['api.github.com'], hosts: [] }),
    )
    writeFileSync(
      path.join(root, '.config/external-tools.json'),
      JSON.stringify({ tools: { cmake: { version: '4.4.4' } } }),
    )
    assert.equal(checkConfigSecurity(root).checkedFiles, 2)
    assert.equal(runCheckConfigSecurityCli([], root), 0)
    assert.equal(runCheckConfigSecurityCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.config/fetch-allowlist.json'),
      JSON.stringify({ allowDomains: ['*'] }),
    )
    assert.equal(runCheckConfigSecurityCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-config-security.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkConfigSecurity().ok, true)
})
