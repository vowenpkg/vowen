import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { fallowPublicPackages } from '../../../../.vowen/scripts/analysis/public-packages.mts'

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-public-packages-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('fallowPublicPackages returns empty array when pnpm-workspace.yaml is missing', t => {
  const root = createTempRepo(t)
  assert.deepEqual(fallowPublicPackages(root), [])
})

test('fallowPublicPackages returns empty array when packages block has no include patterns', t => {
  const root = createTempRepo(t)
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    "packages:\n  - '!packages/ignored/**'\n",
  )
  assert.deepEqual(fallowPublicPackages(root), [])
})

test('fallowPublicPackages discovers, deduplicates, and sorts public package names', t => {
  const root = createTempRepo(t)
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    [
      'packages:',
      "  - 'packages/*'",
      "  - 'apps/*'",
      "  - '!packages/excluded-slash/'",
      "  - '!packages/excluded-noslash'",
      "  - '!'",
    ].join('\n'),
  )

  const writePkg = (rel: string, manifest: unknown) => {
    const dir = path.join(root, rel)
    mkdirSync(dir, { recursive: true })
    if (manifest !== undefined) {
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest))
    }
  }

  writePkg('packages/zebra', { name: '@scope/zebra' })
  writePkg('packages/alpha', { name: '@scope/alpha', private: false })
  writePkg('packages/alpha-dup', { name: '@scope/alpha' })
  writePkg('packages/private-pkg', { name: '@scope/private', private: true })
  writePkg('packages/no-name', { version: '1.0.0' })
  writePkg('packages/non-string-name', { name: 123 })
  writePkg('packages/null-manifest', null)
  writePkg('packages/missing-manifest', undefined)
  writePkg('packages/excluded-slash', { name: '@scope/excluded-slash' })
  writePkg('packages/excluded-noslash', { name: '@scope/excluded-noslash' })
  writePkg('packages/alpha/node_modules/nested', { name: '@scope/nested' })
  writePkg('apps/.dot-app', { name: '@scope/dot-app' })

  assert.deepEqual(fallowPublicPackages(root), [
    '@scope/alpha',
    '@scope/dot-app',
    '@scope/zebra',
  ])
})
