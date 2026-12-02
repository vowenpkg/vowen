import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkStorybookConfig,
  checkStorybookText,
  runCheckStorybookConfigCli,
} from '../../../../packages/check/code-is-law/check-storybook-config.mts'

test('checkStorybookText catches telemetry enabled, plaintext http:// refs, TLS bypass, and eval devtools', () => {
  const clean = [
    '// disableTelemetry: false',
    'export default { core: { disableTelemetry: true }, refs: { ui: { url: "https://ui.example.com" } } }',
  ].join('\n')
  assert.deepEqual(checkStorybookText('.storybook/main.ts', clean), [])

  const bad = [
    'export default {',
    '  core: { disableTelemetry: false },',
    '  refs: { ui: { url: "http://ui.example.com" } },',
    '  env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },',
    '  devtool: "eval-source-map",',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkStorybookText('.storybook/main.ts', bad).map(v => v.rule),
    [
      'storybook-telemetry-enabled',
      'storybook-plaintext-ref-url',
      'storybook-tls-disabled',
      'storybook-eval-devtool',
    ],
  )
})

test('checkStorybookConfig scans .storybook configs and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-sb-'))
  try {
    assert.equal(checkStorybookConfig(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.storybook'), { recursive: true })
    writeFileSync(
      path.join(root, '.storybook/main.ts'),
      'export default { core: { disableTelemetry: true } }\n',
    )
    assert.equal(runCheckStorybookConfigCli([], root), 0)
    assert.equal(runCheckStorybookConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.storybook/preview.ts'),
      'export const x = { disableTelemetry: false }\n',
    )
    assert.equal(runCheckStorybookConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkStorybookConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-storybook-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
