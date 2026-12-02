import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  findBranchPinViolations,
  findLockstepViolations,
  findPortMapGaps,
  findPortViolations,
  findReleaseTagViolations,
  isBranchPinnedPort,
  listVowenComposites,
  runCheck,
} from '../../../../.vowen/scripts/check/action-ports-are-lock-stepped.mts'

import type { GitmodulesEntry } from '../../../../.vowen/scripts/git/modules.mts'
import type { CompositePort } from '../../../../.vowen/scripts/github/action-port-map.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  '.vowen/scripts/check/action-ports-are-lock-stepped.mts',
)

function writeRepoFile(root: string, rel: string, content = ''): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
  return abs
}

function makeGitmodulesEntry(
  overrides: Partial<GitmodulesEntry> = {},
): GitmodulesEntry {
  return {
    branch: 'v1.0.0',
    fullCheckoutReason: undefined,
    hasSparse: true,
    headerDate: undefined,
    headerPrefix: undefined,
    headerSha:
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    line: 1,
    name: 'upstream/actions-checkout',
    path: '.upstream/actions-checkout',
    ref: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    shallow: true,
    sparse: '/*',
    sparseMode: 'no-cone',
    url: 'https://github.com/actions/checkout',
    verify: 'none',
    ...overrides,
  }
}

test('listVowenComposites returns empty member inventory when actions dir is missing', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-apls-empty-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.deepEqual(listVowenComposites(root), {
    names: [],
    templateSource: false,
  })
})

test('listVowenComposites enumerates top-level and grouped composites in member repos', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-apls-member-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFile(root, '.github/actions/vowen/README.md', 'ignored loose file')
  writeRepoFile(root, '.github/actions/vowen/checkout/action.yml', 'name: c\n')
  writeRepoFile(
    root,
    '.github/actions/vowen/cargo/auth/action.yml',
    'name: a\n',
  )
  writeRepoFile(root, '.github/actions/vowen/cargo/README.md', 'ignored')
  mkdirSync(path.join(root, '.github/actions/vowen/cargo/not-composite'), {
    recursive: true,
  })
  mkdirSync(path.join(root, '.github/actions/vowen/empty-group'), {
    recursive: true,
  })

  assert.deepEqual(listVowenComposites(root), {
    names: ['cargo/auth', 'checkout'],
    templateSource: false,
  })
})

test('listVowenComposites handles template source without conditional directory', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-apls-tmpl-nocond-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFile(
    root,
    'template/base/universal/.github/actions/vowen/checkout/action.yml',
    'name: checkout\n',
  )

  assert.deepEqual(listVowenComposites(root), {
    names: ['checkout'],
    templateSource: true,
  })
})

test('listVowenComposites merges universal and conditional overlays in template source', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-apls-tmpl-cond-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFile(
    root,
    'template/base/universal/.github/actions/vowen/checkout/action.yml',
    'name: checkout\n',
  )
  writeRepoFile(root, 'template/base/conditional/README.md', 'ignore')
  mkdirSync(path.join(root, 'template/base/conditional/empty-overlay'), {
    recursive: true,
  })
  writeRepoFile(
    root,
    'template/base/conditional/rust/.github/actions/vowen/cargo/auth/action.yml',
    'name: cargo-auth\n',
  )
  writeRepoFile(
    root,
    'template/base/conditional/rust/.github/actions/vowen/checkout/action.yml',
    'name: checkout\n',
  )

  assert.deepEqual(listVowenComposites(root), {
    names: ['cargo/auth', 'checkout'],
    templateSource: true,
  })
})

test('findPortMapGaps detects undeclared and stale entries according to templateSource', () => {
  const portMap: Record<string, readonly CompositePort[]> = {
    alpha: [],
    staleOne: [],
  }

  assert.deepEqual(
    findPortMapGaps(
      { names: ['alpha', 'undeclaredOne'], templateSource: true },
      portMap,
    ),
    {
      stale: ['staleOne'],
      undeclared: ['undeclaredOne'],
    },
  )

  assert.deepEqual(
    findPortMapGaps(
      { names: ['alpha', 'undeclaredOne'], templateSource: false },
      portMap,
    ),
    {
      stale: [],
      undeclared: ['undeclaredOne'],
    },
  )

  const defaultGaps = findPortMapGaps({ names: [], templateSource: false })
  assert.deepEqual(defaultGaps, { stale: [], undeclared: [] })
})

test('isBranchPinnedPort identifies ports anchored by portedSha', () => {
  assert.equal(
    isBranchPinnedPort({
      portedAt: 'main',
      portedOn: '2026-08-04',
      portedSha: 'ffdc20ef9208b774c9a99db718b9b02c64d84e70',
      upstream: 'actions/toolkit',
    }),
    true,
  )
  assert.equal(
    isBranchPinnedPort({
      portedAt: 'v7.0.1',
      upstream: 'actions/checkout',
    }),
    false,
  )
})

test('findReleaseTagViolations checks unset branch and release-tag format', () => {
  const tagPort: CompositePort = {
    portedAt: 'v7.0.1',
    upstream: 'actions/checkout',
  }
  const branchPort: CompositePort = {
    portedAt: 'main',
    portedOn: '2026-08-04',
    portedSha: 'ffdc20ef9208b774c9a99db718b9b02c64d84e70',
    upstream: 'actions/toolkit',
  }

  assert.deepEqual(
    findReleaseTagViolations(
      'checkout',
      'upstream/actions-checkout',
      tagPort,
      makeGitmodulesEntry({ branch: undefined }),
    ),
    [
      'checkout: upstream/actions-checkout pins branch "(unset)" — not a release tag, and the port declares no portedSha for a branch pin',
    ],
  )

  assert.deepEqual(
    findReleaseTagViolations(
      'checkout',
      'upstream/actions-checkout',
      tagPort,
      makeGitmodulesEntry({ branch: 'main' }),
    ),
    [
      'checkout: upstream/actions-checkout pins branch "main" — not a release tag, and the port declares no portedSha for a branch pin',
    ],
  )

  assert.deepEqual(
    findReleaseTagViolations(
      'checkout',
      'upstream/actions-checkout',
      tagPort,
      makeGitmodulesEntry({ branch: 'v7.0.1' }),
    ),
    [],
  )

  assert.deepEqual(
    findReleaseTagViolations(
      'cache-pnpm-store',
      'upstream/actions-toolkit',
      branchPort,
      makeGitmodulesEntry({ branch: 'main' }),
    ),
    [],
  )
})

test('findBranchPinViolations checks portedSha match and portedOn date format', () => {
  const tagPort: CompositePort = {
    portedAt: 'v7.0.1',
    upstream: 'actions/checkout',
  }
  assert.deepEqual(
    findBranchPinViolations(
      'checkout',
      'upstream/actions-checkout',
      tagPort,
      makeGitmodulesEntry(),
    ),
    [],
  )

  const branchPort: CompositePort = {
    portedAt: 'main',
    portedOn: '2026-08-04',
    portedSha: 'ffdc20ef9208b774c9a99db718b9b02c64d84e70',
    upstream: 'actions/toolkit',
  }
  assert.deepEqual(
    findBranchPinViolations(
      'cache-pnpm-store',
      'upstream/actions-toolkit',
      branchPort,
      makeGitmodulesEntry({
        branch: 'main',
        ref: 'ffdc20ef9208b774c9a99db718b9b02c64d84e70',
      }),
    ),
    [],
  )

  const driftViolations = findBranchPinViolations(
    'cache-pnpm-store',
    'upstream/actions-toolkit',
    {
      portedAt: 'main',
      portedSha: 'ffdc20ef9208b774c9a99db718b9b02c64d84e70',
      upstream: 'actions/toolkit',
    },
    makeGitmodulesEntry({
      branch: 'main',
      ref: '1111111111111111111111111111111111111111',
    }),
  )
  assert.equal(driftViolations.length, 2)
  assert.match(driftViolations[0]!, /ported at ffdc20ef9208/)
  assert.match(driftViolations[1]!, /portedOn is "\(unset\)"/)

  const badDateViolations = findBranchPinViolations(
    'cache-pnpm-store',
    'upstream/actions-toolkit',
    {
      portedAt: 'main',
      portedOn: '2026/08/04',
      portedSha: 'ffdc20ef9208b774c9a99db718b9b02c64d84e70',
      upstream: 'actions/toolkit',
    },
    makeGitmodulesEntry({
      branch: 'main',
      ref: 'ffdc20ef9208b774c9a99db718b9b02c64d84e70',
    }),
  )
  assert.equal(badDateViolations.length, 1)
  assert.match(badDateViolations[0]!, /portedOn is "2026\/08\/04"/)
})

test('findPortViolations reports missing sha256 stamp, portedAt drift, and clean ports', () => {
  const port: CompositePort = {
    portedAt: 'v7.0.1',
    upstream: 'actions/checkout',
  }

  assert.deepEqual(
    findPortViolations(
      'checkout',
      'upstream/actions-checkout',
      port,
      makeGitmodulesEntry({ branch: 'v7.0.1' }),
    ),
    [],
  )

  const violations = findPortViolations(
    'checkout',
    'upstream/actions-checkout',
    port,
    makeGitmodulesEntry({ branch: 'v7.0.2', headerSha: undefined }),
  )
  assert.equal(violations.length, 2)
  assert.match(violations[0]!, /has no `sha256:` content-hash stamp/)
  assert.match(
    violations[1]!,
    /ported at v7\.0\.1 but actions\/checkout is pinned at v7\.0\.2/,
  )
})

test('findLockstepViolations flags missing .gitmodules blocks and delegates present ones', () => {
  const portMap: Record<string, readonly CompositePort[]> = {
    checkout: [{ portedAt: 'v7.0.1', upstream: 'actions/checkout' }],
    missing: [{ portedAt: 'v1.0.0', upstream: 'acme/missing' }],
  }
  const entries = [
    makeGitmodulesEntry({
      branch: 'v7.0.1',
      name: 'upstream/actions-checkout',
    }),
  ]
  assert.deepEqual(findLockstepViolations(entries, portMap), [
    'missing: ports acme/missing but .gitmodules has no "upstream/acme-missing" block — run `node .vowen/scripts/vendor-actions.mts`',
  ])

  assert.ok(findLockstepViolations([]).length > 0)
})

test('runCheck returns 0 for empty repos, compliant members, and compliant template sources', t => {
  const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-apls-run-empty-'))
  t.after(() => rmSync(emptyRoot, { recursive: true, force: true }))
  assert.equal(runCheck(emptyRoot), 0)

  const memberRoot = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-apls-run-member-'),
  )
  t.after(() => rmSync(memberRoot, { recursive: true, force: true }))
  writeRepoFile(
    memberRoot,
    '.github/actions/vowen/original/action.yml',
    'name: original\n',
  )
  assert.equal(runCheck(memberRoot, { original: [] }), 0)

  const tmplRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-apls-run-tmpl-'))
  t.after(() => rmSync(tmplRoot, { recursive: true, force: true }))
  writeRepoFile(
    tmplRoot,
    'template/base/universal/.github/actions/vowen/checkout/action.yml',
    'name: checkout\n',
  )
  writeRepoFile(
    tmplRoot,
    'template/base/universal/.github/actions/vowen/original/action.yml',
    'name: original\n',
  )
  writeRepoFile(
    tmplRoot,
    '.gitmodules',
    [
      '# actions-checkout-v7.0.1 (2026-08-04) sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      '[submodule "upstream/actions-checkout"]',
      '\tpath = .upstream/actions-checkout',
      '\turl = https://github.com/actions/checkout',
      '\tbranch = v7.0.1',
      '',
    ].join('\n'),
  )
  assert.equal(
    runCheck(tmplRoot, {
      checkout: [{ portedAt: 'v7.0.1', upstream: 'actions/checkout' }],
      original: [],
    }),
    0,
  )
})

test('runCheck logs violations and returns 1 for undeclared, stale, and missing .gitmodules', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-apls-run-fail-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  writeRepoFile(
    root,
    'template/base/universal/.github/actions/vowen/undeclared/action.yml',
    'name: u\n',
  )

  const stderrChunks: string[] = []
  t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array): boolean => {
      stderrChunks.push(String(chunk))
      return true
    },
  )

  const code = runCheck(root, {
    staleKey: [{ portedAt: 'v1.0.0', upstream: 'acme/stale' }],
  })
  assert.equal(code, 1)
  const output = stderrChunks.join('')
  assert.match(output, /\[action-ports-are-lock-stepped\]/)
  assert.match(output, /undeclared: no port-map entry/)
  assert.match(output, /staleKey: port-map entry has no composite dir/)
  assert.match(output, /staleKey: ports acme\/stale/)
})

test('CLI entrypoint responds to --describe --json and --help', () => {
  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0)
  assert.match(describeResult.stdout, /action-ports-are-lock-stepped/)

  const helpResult = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/check\/action-ports-are-lock-stepped\.mts/,
  )
})
