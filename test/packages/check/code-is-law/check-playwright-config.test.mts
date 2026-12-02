import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkPlaywrightConfig,
  checkPlaywrightConfigText,
  runCheckPlaywrightConfigCli,
} from '../../../../packages/check/code-is-law/check-playwright-config.mts'

test('checkPlaywrightConfigText catches TLS bypass, forbidOnly: false, unsafe launch args, and plaintext baseURL', () => {
  const clean = [
    '// ignoreHTTPSErrors: true',
    'export default {',
    '  forbidOnly: !!process.env.CI,',
    '  use: { baseURL: "http://localhost:3000" },',
    '}',
  ].join('\n')
  assert.deepEqual(checkPlaywrightConfigText('playwright.config.ts', clean), [])

  const bad = [
    'export default {',
    '  forbidOnly: false,',
    '  use: {',
    '    ignoreHTTPSErrors: true,',
    '    baseURL: "http://staging.example.com",',
    '    launchOptions: { args: ["--no-sandbox"] },',
    '  },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkPlaywrightConfigText('playwright.config.ts', bad).map(v => v.rule),
    [
      'playwright-forbid-only-disabled',
      'playwright-ignore-https-errors',
      'playwright-plaintext-base-url',
      'playwright-unsafe-launch-arg',
    ],
  )
})

test('checkPlaywrightConfig runs on fixtures, CLI, and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-pw-'))
  try {
    assert.equal(checkPlaywrightConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.config/playwright'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/playwright/base.mts'),
      'export const use = { baseURL: "https://example.com" }\n',
    )
    assert.equal(runCheckPlaywrightConfigCli([], root), 0)
    assert.equal(runCheckPlaywrightConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'playwright.config.ts'),
      'export default { use: { ignoreHTTPSErrors: true } }\n',
    )
    assert.equal(runCheckPlaywrightConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkPlaywrightConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-playwright-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
