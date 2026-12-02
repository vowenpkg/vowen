import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  AGENTSHIELD,
  config,
  FNOX,
  JACTIONLINT,
  OPENGREP,
  SECURITY_TOOLS_CONFIG_PATH,
  SKILLSPECTOR,
  TRIVY,
  TRUFFLEHOG,
  UV,
  ZIZMOR,
} from '../../../../../../.vowen/scripts/setup/security/lib/tool-config.mts'

test('tool-config exports validated manifest path, config, and tool entries', () => {
  assert.ok(existsSync(SECURITY_TOOLS_CONFIG_PATH))
  assert.equal(path.basename(SECURITY_TOOLS_CONFIG_PATH), 'external-tools.json')
  assert.equal(typeof config.tools, 'object')

  assert.equal(AGENTSHIELD, config.tools['agentshield'])
  assert.equal(FNOX, config.tools['fnox'])
  assert.equal(JACTIONLINT, config.tools['jactionlint'])
  assert.equal(ZIZMOR, config.tools['zizmor'])
  assert.equal(TRUFFLEHOG, config.tools['trufflehog'])
  assert.equal(TRIVY, config.tools['trivy'])
  assert.equal(OPENGREP, config.tools['opengrep'])
  assert.equal(UV, config.tools['uv'])
  assert.equal(SKILLSPECTOR, config.tools['skillspector'])
})

test('tool-config throws diagnostic error when checkToolsConfig rejects manifest', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-tool-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const toolConfigUrl = pathToFileURL(
    path.resolve(
      process.cwd(),
      '.vowen/scripts/setup/security/lib/tool-config.mts',
    ),
  ).href

  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/setup/security/lib/tool-config.mts') &&
      specifier.endsWith('/validators.generated.mts')
    ) {
      return { shortCircuit: true, url: 'mock:invalid-validators' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:invalid-validators') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function checkToolsConfig() { return false }',
      }
    }
    return nextLoad(url, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(toolConfigUrl)})`,
    ],
    { encoding: 'utf8' },
  )

  assert.notEqual(run.status, 0)
  assert.match(
    run.stderr,
    /setup:security-tools: external-tools\.json does not match the ToolsConfig schema\./u,
  )
  assert.match(run.stderr, /external-tools-are-valid\.mts/u)
})
