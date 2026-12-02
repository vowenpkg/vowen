import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkAgentBrowser,
  checkAgentBrowserMcpText,
  checkChromeLaunchText,
  checkReadOnlyPolicyText,
  runCheckAgentBrowserCli,
} from '../../../../packages/check/code-is-law/check-agent-browser.mts'

test('agent-browser parsers catch invalid JSON, unsafe policy/flags, and broken references', () => {
  assert.deepEqual(
    checkReadOnlyPolicyText('{bad').map(v => v.rule),
    ['browser-invalid-json'],
  )
  assert.deepEqual(
    checkChromeLaunchText('[]').map(v => v.rule),
    ['browser-invalid-json'],
  )
  assert.deepEqual(
    checkAgentBrowserMcpText('{bad', '.').map(v => v.rule),
    ['browser-invalid-json'],
  )

  assert.deepEqual(
    checkReadOnlyPolicyText(
      JSON.stringify({ default: 'deny', allow: ['navigate', 'read'] }),
    ),
    [],
  )
  assert.deepEqual(checkReadOnlyPolicyText(JSON.stringify({ default: 'deny' })), [])
  assert.deepEqual(checkChromeLaunchText('{}'), [])
  assert.deepEqual(checkChromeLaunchText('{"browser":{}}'), [])
  assert.deepEqual(checkChromeLaunchText('{"browser":{"launchOptions":{}}}'), [])
  assert.deepEqual(checkAgentBrowserMcpText('{}', '.'), [])
  assert.deepEqual(
    checkReadOnlyPolicyText(
      JSON.stringify({ default: 'allow', allow: ['click', '*'] }),
    ).map(v => v.rule),
    [
      'browser-policy-not-deny-default',
      'browser-policy-unsafe-action',
      'browser-policy-unsafe-action',
    ],
  )

  assert.deepEqual(
    checkChromeLaunchText(
      JSON.stringify({ browser: { launchOptions: { args: ['--headless'] } } }),
    ),
    [],
  )
  assert.deepEqual(
    checkChromeLaunchText(
      JSON.stringify({
        browser: {
          launchOptions: {
            args: ['--no-sandbox', '--disable-web-security'],
          },
        },
      }),
    ).map(v => v.rule),
    ['browser-unsafe-chrome-flag', 'browser-unsafe-chrome-flag'],
  )
})

test('checkAgentBrowser runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-browser-'))
  try {
    assert.equal(runCheckAgentBrowserCli([], root), 0)

    mkdirSync(path.join(root, '.config/agent-browser'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/agent-browser/read-only-policy.json'),
      JSON.stringify({ default: 'deny', allow: ['read'] }),
    )
    writeFileSync(
      path.join(root, '.config/agent-browser/chrome-launch.json'),
      JSON.stringify({ browser: { launchOptions: { args: [] } } }),
    )
    writeFileSync(
      path.join(root, '.config/agent-browser/banner.js'),
      'console.log(1)\n',
    )
    writeFileSync(
      path.join(root, '.config/agent-browser/mcp-config.json'),
      JSON.stringify({
        contentBoundaries: true,
        actionPolicy: '.config/agent-browser/read-only-policy.json',
        initScripts: ['.config/agent-browser/banner.js'],
      }),
    )
    assert.equal(checkAgentBrowser(root).checkedFiles, 3)
    assert.equal(runCheckAgentBrowserCli([], root), 0)
    assert.equal(runCheckAgentBrowserCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.config/agent-browser/mcp-config.json'),
      JSON.stringify({
        contentBoundaries: false,
        actionPolicy: 'missing.json',
        initScripts: ['missing.js'],
      }),
    )
    assert.deepEqual(
      checkAgentBrowser(root).violations.map(v => v.rule),
      [
        'browser-boundaries-disabled',
        'browser-missing-referenced-file',
        'browser-missing-referenced-file',
      ],
    )
    assert.equal(runCheckAgentBrowserCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-agent-browser.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkAgentBrowser().ok, true)
})
