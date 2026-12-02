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
import test from 'node:test'

import {
  findGitmodules,
  isCatalogGitSubmodule,
  planGitSubmodule,
  reconcileGitSubmodules,
} from '../../../../../.vowen/scripts/external-tools/git/submodule.mts'
import type { CatalogGitSubmodule } from '../../../../../.vowen/scripts/external-tools/git/submodule.mts'

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'
const VALID_HASH = 'a'.repeat(64)
const ALT_HASH = 'b'.repeat(64)

function makeTool(
  overrides: Partial<CatalogGitSubmodule> = {},
): CatalogGitSubmodule {
  return {
    integrity: `sha256:${VALID_HASH}`,
    origin: 'git',
    ref: 'v1.2.3',
    repository: 'https://github.com/example/upstream.git',
    sha: VALID_SHA,
    submodule: {
      path: 'vendor/upstream',
      shallow: true,
      sparse: ['src/', 'LICENSE'],
      verify: 'node --check vendor/upstream/src/index.js',
    },
    version: '1.2.3',
    versionDate: '2026-01-15',
    ...overrides,
  }
}

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-git-submodule-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('isCatalogGitSubmodule identifies git submodule entries and rejects others', () => {
  assert.equal(isCatalogGitSubmodule(null), false)
  assert.equal(isCatalogGitSubmodule(undefined), false)
  assert.equal(isCatalogGitSubmodule('git'), false)
  assert.equal(isCatalogGitSubmodule(42), false)
  assert.equal(
    isCatalogGitSubmodule({
      origin: 'npm',
      submodule: { path: 'x', shallow: true, sparse: [] },
    }),
    false,
  )
  assert.equal(isCatalogGitSubmodule({ origin: 'git' }), false)
  assert.equal(isCatalogGitSubmodule(makeTool()), true)
})

test('findGitmodules walks upward to the nearest .gitmodules or returns undefined', t => {
  const dir = createTempDir(t)
  const nestedDir = path.join(dir, 'a', 'b', 'c')
  mkdirSync(nestedDir, { recursive: true })
  const manifestPath = path.join(nestedDir, 'external-tools.json')
  writeFileSync(manifestPath, '{}')

  assert.equal(findGitmodules(manifestPath), undefined)

  const rootGitmodules = path.join(dir, '.gitmodules')
  writeFileSync(rootGitmodules, '')
  assert.equal(findGitmodules(manifestPath), rootGitmodules)

  const closerGitmodules = path.join(dir, 'a', 'b', '.gitmodules')
  writeFileSync(closerGitmodules, '')
  assert.equal(findGitmodules(manifestPath), closerGitmodules)
})

test('planGitSubmodule validates required metadata and single matching entry', () => {
  const baseText = [
    `# demo-v1.2.3 (2026-01-15) sha256:${VALID_HASH}`,
    '[submodule "vendor/upstream"]',
    '\tpath = vendor/upstream',
    '\turl = https://github.com/example/upstream.git',
    '\tbranch = v1.2.3',
    `\tref = ${VALID_SHA}`,
    '\tshallow = true',
    '\tsparse-checkout = src/ LICENSE',
    '\tverify = node --check vendor/upstream/src/index.js',
  ].join('\n')

  assert.throws(
    () => planGitSubmodule(baseText, 'demo', makeTool({ version: undefined })),
    /demo: Git submodule tools require version and versionDate/,
  )
  assert.throws(
    () =>
      planGitSubmodule(baseText, 'demo', makeTool({ versionDate: undefined })),
    /demo: Git submodule tools require version and versionDate/,
  )
  assert.throws(
    () =>
      planGitSubmodule(baseText, 'demo', makeTool({ integrity: undefined })),
    /demo: Git submodule tools require sha256 integrity/,
  )
  assert.throws(
    () =>
      planGitSubmodule(baseText, 'demo', makeTool({ integrity: 'sha512-abc' })),
    /demo: Git submodule tools require sha256 integrity/,
  )

  assert.throws(
    () => planGitSubmodule('', 'demo', makeTool()),
    /demo: expected one \.gitmodules entry at vendor\/upstream; saw 0/,
  )

  const duplicateText = `${baseText}\n[submodule "alias"]\n\tpath = vendor/upstream\n`
  assert.throws(
    () => planGitSubmodule(duplicateText, 'demo', makeTool()),
    /demo: expected one \.gitmodules entry at vendor\/upstream; saw 2/,
  )
})

test('planGitSubmodule returns unchanged text when entry already matches', () => {
  const text = [
    `# demo-v1.2.3 (2026-01-15) sha256:${VALID_HASH}`,
    '[submodule "custom-name"]',
    '\tpath = vendor/upstream',
    '\turl = https://github.com/example/upstream.git',
    '\tbranch = v1.2.3',
    `\tref = ${VALID_SHA}`,
    '\tshallow = true',
    '\tsparse-checkout = src/ LICENSE',
    '\tverify = node --check vendor/upstream/src/index.js',
  ].join('\n')

  const plan = planGitSubmodule(text, 'demo', makeTool())
  assert.deepEqual(plan.changes, [])
  assert.equal(plan.text, text)
})

test('planGitSubmodule updates existing fields, replaces header, and handles trailing submodule block', () => {
  const text = [
    `# demo-v1.0.0 (2025-12-01) sha256:${ALT_HASH}`,
    '[submodule "vendor/upstream"]',
    '\tpath = vendor/upstream',
    '\turl = https://github.com/example/old.git',
    '\tbranch = v1.0.0',
    `\tref = ${'f'.repeat(40)}`,
    '\tshallow = false',
    '\tsparse-checkout = old/',
    '\tverify = old-cmd',
    '[submodule "vendor/other"]',
    '\tpath = vendor/other',
    '\turl = https://github.com/example/other.git',
  ].join('\n')

  const plan = planGitSubmodule(text, 'demo', makeTool())
  assert.deepEqual(plan.changes, [
    'repository URL',
    'release ref',
    'commit SHA',
    'shallow checkout',
    'sparse checkout',
    'verification command',
    'version, date, or archive hash',
  ])
  assert.equal(
    plan.text,
    [
      `# demo-v1.2.3 (2026-01-15) sha256:${VALID_HASH}`,
      '[submodule "vendor/upstream"]',
      '\tpath = vendor/upstream',
      '\turl = https://github.com/example/upstream.git',
      '\tbranch = v1.2.3',
      `\tref = ${VALID_SHA}`,
      '\tshallow = true',
      '\tsparse-checkout = src/ LICENSE',
      '\tverify = node --check vendor/upstream/src/index.js',
      '[submodule "vendor/other"]',
      '\tpath = vendor/other',
      '\turl = https://github.com/example/other.git',
    ].join('\n'),
  )
})

test('planGitSubmodule inserts missing fields and header, and deletes verify when undefined', () => {
  const text = [
    '[submodule "vendor/upstream"]',
    '\turl = https://github.com/example/upstream.git',
    '\tverify = obsolete-check',
  ].join('\n')

  const tool = makeTool({
    submodule: {
      path: 'vendor/upstream',
      shallow: true,
      sparse: ['docs/'],
      verify: undefined,
    },
  })

  const plan = planGitSubmodule(text, 'demo', tool)
  assert.deepEqual(plan.changes, [
    'release ref',
    'commit SHA',
    'shallow checkout',
    'sparse checkout',
    'verification command',
    'version, date, or archive hash',
  ])
  assert.equal(
    plan.text,
    [
      `# demo-v1.2.3 (2026-01-15) sha256:${VALID_HASH}`,
      '[submodule "vendor/upstream"]',
      '\turl = https://github.com/example/upstream.git',
      '\tsparse-checkout = docs/',
      '\tshallow = true',
      `\tref = ${VALID_SHA}`,
      '\tbranch = v1.2.3',
      '\tpath = vendor/upstream',
    ].join('\n'),
  )
})

test('planGitSubmodule handles headerless entry when verify stays undefined', () => {
  const text = [
    '[submodule "vendor/upstream"]',
    '\tpath = vendor/upstream',
    '\turl = https://github.com/example/upstream.git',
    '\tbranch = v1.2.3',
    `\tref = ${VALID_SHA}`,
    '\tshallow = true',
    '\tsparse-checkout = src/ LICENSE',
  ].join('\n')

  const tool = makeTool({
    submodule: {
      path: 'vendor/upstream',
      shallow: true,
      sparse: ['src/', 'LICENSE'],
      verify: undefined,
    },
  })

  const plan = planGitSubmodule(text, 'demo', tool)
  assert.deepEqual(plan.changes, ['version, date, or archive hash'])
  assert.equal(
    plan.text,
    [
      `# demo-v1.2.3 (2026-01-15) sha256:${VALID_HASH}`,
      '[submodule "vendor/upstream"]',
      '\tpath = vendor/upstream',
      '\turl = https://github.com/example/upstream.git',
      '\tbranch = v1.2.3',
      `\tref = ${VALID_SHA}`,
      '\tshallow = true',
      '\tsparse-checkout = src/ LICENSE',
    ].join('\n'),
  )
})

test('reconcileGitSubmodules skips non-git manifests and errors when .gitmodules is missing', t => {
  const dir = createTempDir(t)
  const manifestPath = path.join(dir, 'external-tools.json')
  writeFileSync(manifestPath, '{}')

  assert.deepEqual(
    reconcileGitSubmodules(manifestPath, {
      ripgrep: { origin: 'gh-asset', version: '14.0.0' },
    }),
    [],
  )

  assert.throws(
    () =>
      reconcileGitSubmodules(manifestPath, {
        demo: makeTool(),
      }),
    /Git submodule catalog entries require a repository \.gitmodules file/,
  )
})

test('reconcileGitSubmodules supports dry-run and apply across multiple tools', t => {
  const dir = createTempDir(t)
  const manifestPath = path.join(dir, '.config', 'external-tools.json')
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, '{}')

  const gitmodulesPath = path.join(dir, '.gitmodules')
  const initialGitmodules = [
    `# current-v2.0.0 (2026-02-01) sha256:${VALID_HASH}`,
    '[submodule "vendor/current"]',
    '\tpath = vendor/current',
    '\turl = https://github.com/example/current.git',
    '\tbranch = v2.0.0',
    `\tref = ${VALID_SHA}`,
    '\tshallow = true',
    '\tsparse-checkout = README.md',
    '',
    `# stale-v1.0.0 (2025-12-01) sha256:${ALT_HASH}`,
    '[submodule "vendor/stale"]',
    '\tpath = vendor/stale',
    '\turl = https://github.com/example/stale.git',
    '\tbranch = v1.0.0',
    `\tref = ${'c'.repeat(40)}`,
    '\tshallow = true',
    '\tsparse-checkout = lib/',
  ].join('\n')
  writeFileSync(gitmodulesPath, initialGitmodules)

  const tools = {
    ignored: { origin: 'npm', version: '1.0.0' },
    current: makeTool({
      ref: 'v2.0.0',
      repository: 'https://github.com/example/current.git',
      submodule: {
        path: 'vendor/current',
        shallow: true,
        sparse: ['README.md'],
        verify: undefined,
      },
      version: '2.0.0',
      versionDate: '2026-02-01',
    }),
    stale: makeTool({
      ref: 'v1.2.3',
      repository: 'https://github.com/example/stale.git',
      submodule: {
        path: 'vendor/stale',
        shallow: true,
        sparse: ['lib/'],
        verify: undefined,
      },
    }),
  }

  // Default dry-run does not modify .gitmodules.
  const dryPlans = reconcileGitSubmodules(manifestPath, tools)
  assert.deepEqual(dryPlans, [
    {
      name: 'stale',
      changes: ['release ref', 'commit SHA', 'version, date, or archive hash'],
    },
  ])
  assert.equal(readFileSync(gitmodulesPath, 'utf8'), initialGitmodules)

  // Apply writes the updated .gitmodules.
  const appliedPlans = reconcileGitSubmodules(manifestPath, tools, {
    apply: true,
  })
  assert.deepEqual(appliedPlans, dryPlans)
  const written = readFileSync(gitmodulesPath, 'utf8')
  assert.match(written, /# stale-v1\.2\.3 \(2026-01-15\)/)
  assert.match(written, new RegExp(`\tref = ${VALID_SHA}`))

  // Re-running with apply: true when already current returns empty plans and skips writing.
  const noopPlans = reconcileGitSubmodules(manifestPath, tools, { apply: true })
  assert.deepEqual(noopPlans, [])
  assert.equal(readFileSync(gitmodulesPath, 'utf8'), written)
})
