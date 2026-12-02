import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

test('catalog audit checks every import and replacement in an isolated report', t => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-audit-'))
  const report = path.join(temporary, 'catalog-checks.json')
  const manifestPath = path.join(temporary, 'manifest.json')
  t.after(() => rmSync(temporary, { recursive: true, force: true }))
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'src/vowen/catalog/manifest.json'), 'utf8'),
  )
  manifest.entries.push(
    { id: 'module/abab' },
    { id: 'module/vowen-coverage-unknown-fixture' },
  )
  writeFileSync(manifestPath, JSON.stringify(manifest))
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/audit/catalog/check.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 120_000,
      env: {
        ...process.env,
        VOWEN_ROLLDOWN_MODULE: path.join(
          root,
          'node_modules/rolldown/dist/index.mjs',
        ),
        VOWEN_CATALOG_MANIFEST: manifestPath,
        VOWEN_CATALOG_CHECK_REPORT: report,
      },
    },
  )
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const audit = JSON.parse(readFileSync(report, 'utf8'))
  assert.ok(audit.imports.length > 300)
  assert.equal(audit.replacements.length, 2)
  assert.equal(audit.replacements[0].status, 'pass')
  assert.equal(audit.replacements[1].status, 'fail')
  assert.match(audit.replacements[1].error, /Unknown replacement/)
  assert.ok(audit.imports.every(entry => entry.status === 'pass'))
})

test('catalog audit explains how to configure its required Rolldown runtime', t => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/audit/catalog/check.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, VOWEN_ROLLDOWN_MODULE: '' },
    },
  )
  assert.notEqual(result.status, 0)
  assert.match(
    result.stderr,
    /Set VOWEN_ROLLDOWN_MODULE to an installed Rolldown/,
  )
})

test('catalog audit kills imports that exceed its per-module timeout', t => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  const fixture = mkdtempSync(path.join(root, 'catalog/.audit-timeout-'))
  const source = path.relative(path.join(root, 'catalog'), fixture)
  const slowModule = path.join(fixture, 'slow.mjs')
  const noisyModule = path.join(fixture, 'noisy.mjs')
  const temporary = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-catalog-timeout-'),
  )
  const report = path.join(temporary, 'catalog-checks.json')
  const manifestPath = path.join(temporary, 'manifest.json')
  t.after(() => {
    rmSync(fixture, { recursive: true, force: true })
    rmSync(temporary, { recursive: true, force: true })
  })
  mkdirSync(fixture, { recursive: true })
  writeFileSync(
    slowModule,
    'await new Promise(resolve => setTimeout(resolve, 10_000))\n',
  )
  writeFileSync(
    noisyModule,
    "console.error('fixture import diagnostic')\nexport const value = 1\n",
  )
  writeFileSync(
    manifestPath,
    JSON.stringify({
      entries: [
        {
          id: 'utility/noisy-fixture',
          files: { [`${source}/noisy.mjs`]: {} },
        },
        {
          id: 'utility/timeout-fixture',
          files: { [`${source}/slow.mjs`]: {} },
        },
      ],
    }),
  )
  const result = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/audit/catalog/check.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...process.env,
        VOWEN_ROLLDOWN_MODULE: path.join(
          root,
          'node_modules/rolldown/dist/index.mjs',
        ),
        VOWEN_CATALOG_MANIFEST: manifestPath,
        VOWEN_CATALOG_CHECK_REPORT: report,
      },
    },
  )
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const audit = JSON.parse(readFileSync(report, 'utf8'))
  assert.equal(audit.imports.length, 2)
  const noisy = audit.imports.find(
    entry => entry.id === 'utility/noisy-fixture',
  )
  assert.equal(noisy.status, 'pass')
  assert.match(noisy.error, /fixture import diagnostic/)
  const slow = audit.imports.find(
    entry => entry.id === 'utility/timeout-fixture',
  )
  assert.equal(slow.timedOut, true)
  assert.equal(slow.status, 'fail')
})
