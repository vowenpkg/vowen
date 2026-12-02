import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface HttpCall {
  options: Record<string, unknown> | undefined
  url: string
}

interface MockState {
  httpCalls: HttpCall[]
  httpHandler: (
    url: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<unknown>
  publishDateCalls: Array<{ name: string; version: string }>
  publishDateHandler: (
    name: string,
    version: string,
  ) => Promise<string | undefined>
}

const MOCK_KEY = Symbol.for('vowen.test.adminSoakMocks')

const mockState: MockState = {
  httpCalls: [],
  httpHandler: async () => undefined,
  publishDateCalls: [],
  publishDateHandler: async () => undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:admin-soak-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminSoakMocks')]
          export async function httpJson(url, options) {
            state.httpCalls.push({ options, url })
            return await state.httpHandler(url, options)
          }
        `,
      }
    }
    if (url === 'mock:admin-soak-publish-date') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.adminSoakMocks')]
          export async function fetchPackagePublishDate(name, version) {
            state.publishDateCalls.push({ name, version })
            return await state.publishDateHandler(name, version)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/update/admin-soak.mts')) {
      if (specifier === '../http-request.mts') {
        return {
          shortCircuit: true,
          url: 'mock:admin-soak-http-request',
        }
      }
      if (specifier === '../registry/publish-date.mts') {
        return {
          shortCircuit: true,
          url: 'mock:admin-soak-publish-date',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  addDays,
  advanceAdminTsrsPin,
  escapeRegExp,
  fetchNativeBindingFamily,
  fetchPackageManifest,
  readSelectedPin,
  recordAdminSoakExclusions,
  recordCategorySoakExclusions,
  selectAdminDistTagPin,
  selectNativeFamilyEntries,
  selectVitestPeerPins,
  setCanonicalDatedSoakEntry,
  setDatedSoakEntry,
} = await import('../../../../.vowen/scripts/update/admin-soak.mts')
const { sharedTemplateBaseConfigVowenPnpmWorkspaceVowenYamlPath } =
  await import('../../../../.vowen/scripts/paths/util.mts')
const { SOAK_DAYS } =
  await import('../../../../.vowen/scripts/constants/soak.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.httpCalls = []
  mockState.httpHandler = async () => undefined
  mockState.publishDateCalls = []
  mockState.publishDateHandler = async () => undefined
}

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-admin-soak-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeCanonicalWorkspace(root: string, content: string): string {
  const canonicalPath =
    sharedTemplateBaseConfigVowenPnpmWorkspaceVowenYamlPath(root)
  mkdirSync(path.dirname(canonicalPath), { recursive: true })
  writeFileSync(canonicalPath, content, 'utf8')
  return canonicalPath
}

function futureIsoDate(daysAhead = 30): string {
  return new Date(Date.now() + daysAhead * 86_400_000)
    .toISOString()
    .slice(0, 10)
}

test('selectAdminDistTagPin validates packument metadata and integrity digests', () => {
  assert.equal(selectAdminDistTagPin(null), undefined)
  assert.equal(selectAdminDistTagPin([]), undefined)
  assert.equal(selectAdminDistTagPin('bad'), undefined)

  assert.equal(
    selectAdminDistTagPin({
      'dist-tags': null,
      time: {},
      versions: {},
    }),
    undefined,
  )
  assert.equal(
    selectAdminDistTagPin({
      'dist-tags': { latest: 'not-semver' },
      time: {},
      versions: {},
    }),
    undefined,
  )
  assert.equal(
    selectAdminDistTagPin({
      'dist-tags': { latest: 123 },
      time: {},
      versions: {},
    }),
    undefined,
  )
  assert.equal(
    selectAdminDistTagPin({
      'dist-tags': { latest: '1.2.3' },
      time: { '1.2.3': 'invalid-date' },
      versions: { '1.2.3': { dist: { integrity: 'sha512-abc=' } } },
    }),
    undefined,
  )
  assert.equal(
    selectAdminDistTagPin({
      'dist-tags': { latest: '1.2.3' },
      time: { '1.2.3': '2026-01-01T00:00:00.000Z' },
      versions: { '1.2.3': null },
    }),
    undefined,
  )
  assert.equal(
    selectAdminDistTagPin({
      'dist-tags': { latest: '1.2.3' },
      time: { '1.2.3': '2026-01-01T00:00:00.000Z' },
      versions: { '1.2.3': { dist: { integrity: 'md5-abc=' } } },
    }),
    undefined,
  )

  const selected = selectAdminDistTagPin({
    'dist-tags': { latest: '1.2.3' },
    time: { '1.2.3': '2026-01-01T00:00:00.000Z' },
    versions: {
      '1.2.3': { dist: { integrity: 'sha512-aGVsbG8=' } },
    },
  })
  assert.equal(Object.getPrototypeOf(selected), null)
  assert.deepEqual(
    { ...selected },
    {
      published: '2026-01-01T00:00:00.000Z',
      version: '1.2.3',
    },
  )
})

test('advanceAdminTsrsPin handles missing pin, invalid metadata, invalid current version, no-op, and updates', async t => {
  resetMocks()
  const root = createTempRepo(t)
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')

  writeFileSync(workspacePath, 'catalog:\n  oxlint: 1.0.0\n', 'utf8')
  await assert.rejects(
    () => advanceAdminTsrsPin(root),
    /Admin update could not find the tsrs catalog pin/,
  )

  writeFileSync(workspacePath, 'catalog:\n  tsrs: 1.0.0\n', 'utf8')
  mockState.httpHandler = async () => ({ invalid: true })
  await assert.rejects(
    () => advanceAdminTsrsPin(root),
    /Admin update could not verify the tsrs latest dist-tag and publish date/,
  )

  writeFileSync(workspacePath, 'catalog:\n  tsrs: workspace:*\n', 'utf8')
  mockState.httpHandler = async () => ({
    'dist-tags': { latest: '1.1.0' },
    time: { '1.1.0': '2026-02-01T00:00:00.000Z' },
    versions: { '1.1.0': { dist: { integrity: 'sha512-aGVsbG8=' } } },
  })
  await assert.rejects(
    () => advanceAdminTsrsPin(root),
    /Admin update found an invalid TSRS version: workspace:\* → 1\.1\.0\./,
  )

  // Current >= latest -> no write.
  writeFileSync(workspacePath, 'catalog:\n  tsrs: 1.1.0\n', 'utf8')
  await advanceAdminTsrsPin(root)
  assert.equal(readFileSync(workspacePath, 'utf8'), 'catalog:\n  tsrs: 1.1.0\n')

  // Latest > current without canonical file -> updates workspace only.
  writeFileSync(workspacePath, 'catalog:\n  tsrs: 1.0.0\n', 'utf8')
  await advanceAdminTsrsPin(root)
  assert.match(readFileSync(workspacePath, 'utf8'), /tsrs: 1\.1\.0/)

  // Latest > current with read-only canonical file -> updates both and keeps 0o444 lock.
  writeFileSync(workspacePath, 'catalog:\n  tsrs: 1.0.0\n', 'utf8')
  const canonicalPath = writeCanonicalWorkspace(
    root,
    'catalog:\n  tsrs: 1.0.0\n',
  )
  chmodSync(canonicalPath, 0o444)
  try {
    await advanceAdminTsrsPin(root)
    assert.match(readFileSync(workspacePath, 'utf8'), /tsrs: 1\.1\.0/)
    assert.match(readFileSync(canonicalPath, 'utf8'), /tsrs: 1\.1\.0/)
    assert.equal(statSync(canonicalPath).mode & 0o777, 0o444)
  } finally {
    chmodSync(canonicalPath, 0o644)
  }
  assert.equal(
    mockState.httpCalls.at(-1)?.url,
    'https://registry.npmjs.org/tsrs',
  )
})

test('recordAdminSoakExclusions and recordCategorySoakExclusions resolve pins, skip cleared entries, and update vitest peers', async t => {
  resetMocks()
  const root = createTempRepo(t)
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')
  const recent = futureIsoDate(1)
  const cleared = '2020-01-01'

  // Empty / all-missing with ignoreMissing -> early 0 without rewriting.
  writeFileSync(workspacePath, 'catalog:\n  oxlint: 1.0.0\n', 'utf8')
  assert.equal(await recordCategorySoakExclusions(['missing-pkg'], root), 0)
  assert.equal(mockState.publishDateCalls.length, 0)

  // Missing pin with recordAdminSoakExclusions -> throws.
  await assert.rejects(
    () => recordAdminSoakExclusions(['missing-pkg'], root),
    /Admin update could not resolve an exact pin for missing-pkg/,
  )

  // Un-datable package -> throws.
  mockState.publishDateHandler = async () => undefined
  await assert.rejects(
    () => recordAdminSoakExclusions(['oxlint'], root),
    /Admin update could not date oxlint@1\.0\.0/,
  )

  // Un-datable native binding -> throws.
  mockState.httpHandler = async url => {
    if (url.endsWith('/oxlint/1.0.0')) {
      return {
        optionalDependencies: {
          '@oxlint/binding-darwin-arm64': '1.0.0',
        },
      }
    }
    return undefined
  }
  mockState.publishDateHandler = async name =>
    name === 'oxlint' ? recent : undefined
  await assert.rejects(
    () => recordAdminSoakExclusions(['oxlint'], root),
    /Admin update could not date @oxlint\/binding-darwin-arm64@1\.0\.0/,
  )

  // Un-datable vitest peer -> throws.
  writeFileSync(
    workspacePath,
    'catalog:\n  vitest: 4.0.0\nminimumReleaseAgeExclude:\n',
    'utf8',
  )
  mockState.httpHandler = async url => {
    if (url.endsWith('/vitest/4.0.0')) {
      return { dependencies: { '@vitest/runner': '4.0.0' } }
    }
    return undefined
  }
  mockState.publishDateHandler = async name =>
    name === 'vitest' ? cleared : undefined
  await assert.rejects(
    () => recordAdminSoakExclusions(['vitest'], root),
    /Admin update could not date @vitest\/runner@4\.0\.0/,
  )

  // Full end-to-end run without canonical file:
  // - 'cleared-pkg' from readSelectedPin is cleared and skipped (skipCleared: true)
  // - 'tsrs' from catalog + native binding are recent and recorded
  // - 'vitest' from catalog has an older peer that is STILL recorded (skipCleared: false)
  resetMocks()
  writeFileSync(
    workspacePath,
    [
      'catalog:',
      '  tsrs: 2.0.0',
      '  vitest: 4.0.0',
      'minimumReleaseAgeExclude:',
      "  - 'cleared-pkg@1.0.0'",
      '',
    ].join('\n'),
    'utf8',
  )
  mockState.httpHandler = async url => {
    if (url.endsWith('/tsrs/2.0.0')) {
      return {
        optionalDependencies: {
          '@tsrs/darwin-arm64': '2.0.0',
          '@tsrs/unapproved': '2.0.0',
        },
      }
    }
    if (url.endsWith('/vitest/4.0.0')) {
      return {
        dependencies: {
          '@vitest/expect': '^4.0.0',
          tinybench: '^5.0.0',
        },
      }
    }
    return undefined
  }
  const datesByPackage: Record<string, string> = {
    '@tsrs/darwin-arm64': recent,
    '@vitest/expect': '2025-01-10',
    'cleared-pkg': cleared,
    tsrs: recent,
    vitest: cleared,
  }
  mockState.publishDateHandler = async name => datesByPackage[name]
  assert.equal(
    await recordAdminSoakExclusions(['cleared-pkg', 'tsrs', 'vitest'], root),
    0,
  )
  const writtenWorkspace = readFileSync(workspacePath, 'utf8')
  assert.match(writtenWorkspace, /'tsrs@2\.0\.0'/)
  assert.match(writtenWorkspace, /'@tsrs\/darwin-arm64@2\.0\.0'/)
  assert.doesNotMatch(writtenWorkspace, /'@tsrs\/unapproved@2\.0\.0'/)
  assert.match(writtenWorkspace, /'@vitest\/expect@4\.0\.0'/)
  assert.match(
    writtenWorkspace,
    new RegExp(
      `# published: ${recent} \\| removable: ${addDays(recent, SOAK_DAYS)}`,
    ),
  )

  // Category mode WITH canonical file:
  // - 'eslint' is in canonical catalog -> updated in canonical
  // - 'vitest' is NOT in canonical catalog -> skipped in canonical, updated in root workspace
  resetMocks()
  writeFileSync(
    workspacePath,
    [
      'catalog:',
      '  eslint: 9.0.0',
      '  vitest: 4.0.0',
      'minimumReleaseAgeExclude:',
      '',
    ].join('\n'),
    'utf8',
  )
  const canonicalPath = writeCanonicalWorkspace(
    root,
    ['catalog:', '  eslint: 9.0.0', 'minimumReleaseAgeExclude:', ''].join('\n'),
  )
  mockState.httpHandler = async url => {
    if (url.endsWith('/vitest/4.0.0')) {
      return { dependencies: { '@vitest/utils': '4.0.0' } }
    }
    return undefined
  }
  mockState.publishDateHandler = async name =>
    name === 'eslint' ? recent : '2025-02-01'
  assert.equal(
    await recordCategorySoakExclusions(
      ['eslint', 'vitest', 'absent-pkg'],
      root,
    ),
    0,
  )
  const canonicalOut = readFileSync(canonicalPath, 'utf8')
  assert.match(canonicalOut, /'eslint@9\.0\.0': /)
  assert.doesNotMatch(canonicalOut, /@vitest\/utils@4\.0\.0/)
})

test('recordAdminSoakExclusions updates canonical catalog for all pins when canonical exists', async t => {
  resetMocks()
  const root = createTempRepo(t)
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')
  const recent = futureIsoDate(2)

  writeFileSync(
    workspacePath,
    ['catalog:', '  vitest: 4.0.0', 'minimumReleaseAgeExclude:', ''].join('\n'),
    'utf8',
  )
  const canonicalPath = writeCanonicalWorkspace(
    root,
    ['catalog:', '  vitest: 4.0.0', 'minimumReleaseAgeExclude:', ''].join('\n'),
  )
  mockState.httpHandler = async () => ({
    dependencies: { '@vitest/spy': '4.0.0' },
  })
  mockState.publishDateHandler = async () => recent

  assert.equal(await recordAdminSoakExclusions(['vitest'], root), 0)
  const canonicalOut = readFileSync(canonicalPath, 'utf8')
  assert.match(canonicalOut, /'vitest@4\.0\.0': /)
  assert.match(canonicalOut, /'@vitest\/spy@4\.0\.0': /)
})

test('setCanonicalDatedSoakEntry updates existing, inserts new, and throws if block missing', () => {
  assert.throws(
    () => setCanonicalDatedSoakEntry('catalog:\n', 'a@1.0.0', '2026-01-01'),
    /minimumReleaseAgeExclude block is missing in canonical catalog/,
  )

  const updated = setCanonicalDatedSoakEntry(
    [
      'minimumReleaseAgeExclude:',
      "  'a@1.0.0': 2025-01-01",
      'catalog:',
      '  a: 1.0.0',
    ].join('\n'),
    'a@1.0.0',
    '2026-01-02',
  )
  assert.equal(
    updated,
    [
      'minimumReleaseAgeExclude:',
      "  'a@1.0.0': 2026-01-02",
      'catalog:',
      '  a: 1.0.0',
    ].join('\n'),
  )

  const insertedBeforeNextBlock = setCanonicalDatedSoakEntry(
    [
      'minimumReleaseAgeExclude:',
      "  'b@1.0.0': 2025-01-01",
      'catalog:',
      '  b: 1.0.0',
    ].join('\n'),
    'a@1.0.0',
    '2026-01-02',
  )
  assert.equal(
    insertedBeforeNextBlock,
    [
      'minimumReleaseAgeExclude:',
      "  'a@1.0.0': 2026-01-02",
      "  'b@1.0.0': 2025-01-01",
      'catalog:',
      '  b: 1.0.0',
    ].join('\n'),
  )

  const insertedAtEof = setCanonicalDatedSoakEntry(
    'minimumReleaseAgeExclude:\n',
    'a@1.0.0',
    '2026-01-02',
  )
  assert.equal(
    insertedAtEof,
    "minimumReleaseAgeExclude:\n  'a@1.0.0': 2026-01-02\n",
  )
})

test('fetchNativeBindingFamily and selectNativeFamilyEntries cover scopes, tsrs targets, and typescript', async () => {
  resetMocks()
  assert.deepEqual(await fetchNativeBindingFamily('lodash', '4.17.21'), [])
  assert.equal(mockState.httpCalls.length, 0)

  mockState.httpHandler = async () => undefined
  assert.deepEqual(await fetchNativeBindingFamily('@oxlint/cli', '1.0.0'), [])
  assert.equal(
    mockState.httpCalls[0]?.url,
    'https://registry.npmjs.org/@oxlint%2Fcli/1.0.0',
  )

  assert.deepEqual(
    selectNativeFamilyEntries('lodash', '1.0.0', {
      '@lodash/binding-x': '1.0.0',
    }),
    [],
  )
  assert.deepEqual(
    selectNativeFamilyEntries('typescript', '5.8.0', {
      '@typescript/typescript-darwin-arm64': '5.8.0',
      '@typescript/typescript-linux-x64': '5.7.0',
      other: '5.8.0',
    }),
    ['@typescript/typescript-darwin-arm64'],
  )
  assert.deepEqual(
    selectNativeFamilyEntries('tsrs', '1.2.3', {
      '@tsrs/darwin-arm64': '1.2.3',
      '@tsrs/darwin-x64': '1.2.3',
      '@tsrs/linux-arm64-gnu': '1.2.3',
      '@tsrs/linux-arm64-musl': '1.2.3',
      '@tsrs/linux-x64-gnu': '1.2.3',
      '@tsrs/linux-x64-musl': '1.2.3',
      '@tsrs/win32-x64': '1.2.3',
      '@tsrs/new-abi': '1.2.3',
      '@tsrs/darwin-arm64-mismatch': '0.0.1',
    }),
    [
      '@tsrs/darwin-arm64',
      '@tsrs/darwin-x64',
      '@tsrs/linux-arm64-gnu',
      '@tsrs/linux-arm64-musl',
      '@tsrs/linux-x64-gnu',
      '@tsrs/linux-x64-musl',
      '@tsrs/win32-x64',
    ],
  )
  assert.deepEqual(
    selectNativeFamilyEntries('@rolldown/core', '1.0.0', {
      '@rolldown/binding-darwin-arm64': '1.0.0',
      '@rolldown/binding-win32-x64': '1.0.0',
      '@rolldown/other': '1.0.0',
    }),
    ['@rolldown/binding-darwin-arm64', '@rolldown/binding-win32-x64'],
  )
})

test('fetchPackageManifest and selectVitestPeerPins handle manifests and semver mismatches', async () => {
  resetMocks()
  mockState.httpHandler = async () => ({
    dependencies: { '@vitest/runner': '4.0.0' },
  })
  const manifest = await fetchPackageManifest('@scope/pkg', '4.0.0')
  assert.deepEqual(manifest, { dependencies: { '@vitest/runner': '4.0.0' } })
  assert.equal(
    mockState.httpCalls[0]?.url,
    'https://registry.npmjs.org/@scope%2Fpkg/4.0.0',
  )

  assert.deepEqual(selectVitestPeerPins(undefined, '4.0.0'), [])
  assert.deepEqual(
    selectVitestPeerPins(
      { '@vitest/runner': '^4.0.0', 'not-vitest': '1.0.0' },
      '4.1.0',
    ).map(entry => ({ ...entry })),
    [{ name: '@vitest/runner', version: '4.1.0' }],
  )
  assert.throws(
    () => selectVitestPeerPins({ '@vitest/runner': '^5.0.0' }, '4.1.0'),
    /Vitest 4\.1\.0 does not satisfy @vitest\/runner dependency \^5\.0\.0\./,
  )
})

test('readSelectedPin, setDatedSoakEntry, escapeRegExp, and addDays handle formatting and edge cases', () => {
  assert.equal(
    readSelectedPin(
      'minimumReleaseAgeExclude:\n  - \'@scope/pkg+name@1.2.3\'\n  - "other@2.0.0"\n',
      '@scope/pkg+name',
    ),
    '1.2.3',
  )
  assert.equal(
    readSelectedPin('minimumReleaseAgeExclude:\n', 'missing'),
    undefined,
  )

  assert.throws(
    () =>
      setDatedSoakEntry('catalog:\n', 'a@1.0.0', '2026-01-01', '2026-01-08'),
    /minimumReleaseAgeExclude block is missing/,
  )

  // Existing entry with existing `# published:` comment line -> replaces comment in place.
  assert.equal(
    setDatedSoakEntry(
      [
        'minimumReleaseAgeExclude:',
        '  # published: 2025-01-01 | removable: 2025-01-08',
        "  - 'a@1.0.0'",
        'catalog:',
      ].join('\n'),
      'a@1.0.0',
      '2026-01-01',
      '2026-01-08',
    ),
    [
      'minimumReleaseAgeExclude:',
      '  # published: 2026-01-01 | removable: 2026-01-08',
      "  - 'a@1.0.0'",
      'catalog:',
    ].join('\n'),
  )

  // Existing entry without `# published:` comment line -> inserts comment line above entry.
  assert.equal(
    setDatedSoakEntry(
      ['minimumReleaseAgeExclude:', '  - "a@1.0.0" # note'].join('\n'),
      'a@1.0.0',
      '2026-01-01',
      '2026-01-08',
    ),
    [
      'minimumReleaseAgeExclude:',
      '  # published: 2026-01-01 | removable: 2026-01-08',
      "  - 'a@1.0.0'",
    ].join('\n'),
  )

  // Missing entry -> inserts comment + entry at top of block before next block.
  assert.equal(
    setDatedSoakEntry(
      [
        'minimumReleaseAgeExclude:',
        "  - 'b@1.0.0'",
        'catalog:',
        '  b: 1.0.0',
      ].join('\n'),
      'a@1.0.0',
      '2026-01-01',
      '2026-01-08',
    ),
    [
      'minimumReleaseAgeExclude:',
      '  # published: 2026-01-01 | removable: 2026-01-08',
      "  - 'a@1.0.0'",
      "  - 'b@1.0.0'",
      'catalog:',
      '  b: 1.0.0',
    ].join('\n'),
  )

  assert.equal(
    escapeRegExp('a.b+c*?^$()[]{}|\\'),
    'a\\.b\\+c\\*\\?\\^\\$\\(\\)\\[\\]\\{\\}\\|\\\\',
  )
  assert.equal(addDays('2026-01-28', 7), '2026-02-04')
})
