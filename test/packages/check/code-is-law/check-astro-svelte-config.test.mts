import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkAstroSvelteConfig,
  checkAstroSvelteText,
  runCheckAstroSvelteConfigCli,
} from '../../../../packages/check/code-is-law/check-astro-svelte-config.mts'

test('checkAstroSvelteText catches disabled CSRF, unsafe-eval CSP, wildcard domains, and TLS bypass', () => {
  const clean = [
    '// checkOrigin: false',
    'export default { security: { checkOrigin: true } }',
  ].join('\n')
  assert.deepEqual(checkAstroSvelteText('astro.config.mjs', clean), [])

  const bad = [
    'export default {',
    '  security: { checkOrigin: false },',
    '  csp: { directives: ["unsafe-eval"] },',
    '  image: { remotePatterns: [{ hostname: "**" }] },',
    '  env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" },',
    '}',
  ].join('\n')
  assert.deepEqual(
    checkAstroSvelteText('svelte.config.js', bad).map(v => v.rule),
    [
      'framework-csrf-disabled',
      'framework-unsafe-eval-csp',
      'framework-wildcard-allowed-domain',
      'framework-tls-disabled',
    ],
  )
})

test('checkAstroSvelteConfig scans astro/svelte configs and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-astro-'))
  try {
    assert.equal(checkAstroSvelteConfig(root).checkedFiles, 0)
    writeFileSync(path.join(root, 'astro.config.mjs'), 'export default {}\n')
    assert.equal(runCheckAstroSvelteConfigCli([], root), 0)
    assert.equal(runCheckAstroSvelteConfigCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, 'svelte.config.js'),
      'export default { kit: { csrf: { checkOrigin: false } } }\n',
    )
    assert.equal(runCheckAstroSvelteConfigCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkAstroSvelteConfig().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-astro-svelte-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
