import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { describeAnchor as realDescribeAnchor } from '../../../../.vowen/scripts/lib/release-anchor.mts'
import type { ConventionalCommit } from '../../../../.vowen/scripts/changelog/commits.mts'
import type { ReleaseAnchor } from '../../../../.vowen/scripts/lib/release-anchor.mts'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/changelog-is-commit-derived.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href

interface CaptureResult {
  code: number
  stderr: string
  stdout: string
}

interface MockDerivation {
  anchor: ReleaseAnchor
  base: string
  commits: ConventionalCommit[]
  publishedVersion: string | undefined
}

interface MockState {
  derivation: MockDerivation | undefined
  deriveThrows: Error | undefined
  errors: unknown[]
  fails: string[]
  lastTag: string | undefined
  repoRoot: string
  runCaptureHandler: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<CaptureResult>
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  syncRepoRoot?: (next: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.changelogIsCommitDerivedMocks')
const mockState: MockState = {
  derivation: undefined,
  deriveThrows: undefined,
  errors: [],
  fails: [],
  lastTag: undefined,
  repoRoot: os.tmpdir(),
  runCaptureHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:changelog-derived-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.changelogIsCommitDerivedMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].syncRepoRoot = next => {
            REPO_ROOT = next
          }
        `,
      }
    }
    if (url === 'mock:changelog-derived-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.changelogIsCommitDerivedMocks')
          export function getScriptLogger() {
            return {
              error: err => globalThis[key].errors.push(err),
              fail: msg => globalThis[key].fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:changelog-derived-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.changelogIsCommitDerivedMocks')
          export async function runCapture(cmd, args, cwd) {
            return await globalThis[key].runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:changelog-derived-release-anchor') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.changelogIsCommitDerivedMocks')
          export const describeAnchor = globalThis[key].realDescribeAnchor
          export async function lastReleaseTag() {
            return globalThis[key].lastTag
          }
        `,
      }
    }
    if (url === 'mock:changelog-derived-bump-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.changelogIsCommitDerivedMocks')
          export async function deriveReleaseCommits() {
            const err = globalThis[key].deriveThrows
            if (err) {
              throw err
            }
            return globalThis[key].derivation
          }
        `,
      }
    }
    if (url === 'mock:changelog-derived-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:changelog-derived-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.changelogIsCommitDerivedMocks')
          export function runMain(fn, meta) {
            globalThis[key].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:changelog-derived-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:changelog-derived-logger' }
      }
      if (specifier === '../registry/shared.mts') {
        return {
          shortCircuit: true,
          url: 'mock:changelog-derived-registry-shared',
        }
      }
      if (specifier === '../lib/release-anchor.mts') {
        return {
          shortCircuit: true,
          url: 'mock:changelog-derived-release-anchor',
        }
      }
      if (specifier === '../release/bump/run.mts') {
        return { shortCircuit: true, url: 'mock:changelog-derived-bump-run' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:changelog-derived-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:changelog-derived-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

;(mockState as unknown as Record<string, unknown>).realDescribeAnchor =
  realDescribeAnchor

const {
  bulletSet,
  headingVersion,
  hintedSectionFailure,
  loadPendingRelease,
  missingBulletsMessage,
  missingDerivedBullets,
  releaseTagExists,
  topChangelogSection,
} =
  await import('../../../../.vowen/scripts/check/changelog-is-commit-derived.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function setupRepo(
  t: { after: (fn: () => void) => void },
  options: {
    changelog?: string
    derivation?: MockDerivation
    deriveThrows?: Error
    lastTag?: string
    packageJson?: string
    runCaptureHandler?: MockState['runCaptureHandler']
    vowenConfigJson?: string
  } = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-changelog-derived-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  if (options.packageJson !== undefined) {
    writeFileSync(path.join(dir, 'package.json'), options.packageJson, 'utf8')
  }
  if (options.changelog !== undefined) {
    writeFileSync(path.join(dir, 'CHANGELOG.md'), options.changelog, 'utf8')
  }
  if (options.vowenConfigJson !== undefined) {
    const cfgPath = path.join(dir, '.config', 'repo', 'vowen.json')
    mkdirSync(path.dirname(cfgPath), { recursive: true })
    writeFileSync(cfgPath, options.vowenConfigJson, 'utf8')
  }

  const prevRoot = mockState.repoRoot
  const prevLastTag = mockState.lastTag
  const prevDerivation = mockState.derivation
  const prevDeriveThrows = mockState.deriveThrows
  const prevCapture = mockState.runCaptureHandler
  const prevExitCode = process.exitCode

  mockState.repoRoot = dir
  mockState.syncRepoRoot?.(dir)
  mockState.lastTag = options.lastTag
  mockState.derivation = options.derivation
  mockState.deriveThrows = options.deriveThrows
  mockState.runCaptureHandler =
    options.runCaptureHandler ??
    (async () => ({ code: 0, stderr: '', stdout: '' }))
  mockState.fails.length = 0
  mockState.errors.length = 0
  process.exitCode = undefined

  t.after(() => {
    mockState.repoRoot = prevRoot
    mockState.syncRepoRoot?.(prevRoot)
    mockState.lastTag = prevLastTag
    mockState.derivation = prevDerivation
    mockState.deriveThrows = prevDeriveThrows
    mockState.runCaptureHandler = prevCapture
    process.exitCode = prevExitCode
  })

  return dir
}

describe('changelog-is-commit-derived', () => {
  it('registers entrypoint with runMain when invoked as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
  })

  it('topChangelogSection skips [Unreleased], ignores fenced headings, and slices to next version', () => {
    assert.equal(
      topChangelogSection('# Changelog\n\n## [Unreleased]\n\n- note\n'),
      undefined,
    )

    const md = [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '- pending hand note',
      '',
      '## [1.2.0](https://github.com/org/repo/releases/tag/v1.2.0) - 2026-01-02',
      '',
      '```md',
      '## [0.0.0] - fenced example',
      '```',
      '',
      '### Added',
      '',
      '- add feature',
      '',
      '## [1.1.0] - 2026-01-01',
      '',
      '- older note',
    ].join('\n')

    const top = topChangelogSection(md)
    assert.ok(top)
    assert.match(top, /^## \[1\.2\.0\]/)
    assert.match(top, /## \[0\.0\.0\] - fenced example/)
    assert.ok(!top.includes('## [1.1.0]'))

    const single = '## v1.0.0 - 2026-01-01\n\n- init\n'
    assert.equal(
      topChangelogSection(single),
      '## v1.0.0 - 2026-01-01\n\n- init',
    )
  })

  it('headingVersion extracts semver from section headings', () => {
    assert.equal(
      headingVersion('## [1.2.3](https://example.com) - 2026-01-01\n- x'),
      '1.2.3',
    )
    assert.equal(headingVersion('## v2.0.1 - 2026-01-01'), '2.0.1')
    assert.equal(headingVersion('## Unparseable heading'), undefined)
    assert.equal(headingVersion(''), undefined)
  })

  it('releaseTagExists checks prefixed and bare tags via git tag -l', async t => {
    setupRepo(t, {
      runCaptureHandler: async () => ({
        code: 0,
        stderr: '',
        stdout: 'v1.2.3\n',
      }),
    })
    assert.equal(await releaseTagExists('1.2.3'), true)

    setupRepo(t, {
      runCaptureHandler: async () => ({
        code: 0,
        stderr: '',
        stdout: '1.2.3\n',
      }),
    })
    assert.equal(await releaseTagExists('1.2.3'), true)

    setupRepo(t, {
      runCaptureHandler: async () => ({
        code: 0,
        stderr: '',
        stdout: 'v1.2.2\n',
      }),
    })
    assert.equal(await releaseTagExists('1.2.3'), false)

    setupRepo(t, {
      runCaptureHandler: async () => ({
        code: 1,
        stderr: 'err',
        stdout: 'v1.2.3\n',
      }),
    })
    assert.equal(await releaseTagExists('1.2.3'), false)
  })

  it('bulletSet and missingDerivedBullets tolerate hand extras and ignore fenced code blocks', () => {
    const section = [
      '## [1.2.0] - 2026-01-02',
      '',
      '```md',
      '- fake fenced bullet',
      '```',
      '',
      '### Added',
      '',
      '- add alpha',
      '  wrapped continuation line',
      '- hand-written note',
      '',
      '### Internal',
      '',
      '- internal cleanup',
    ].join('\n')

    assert.deepEqual([...bulletSet(section)].toSorted(), [
      '- add alpha',
      '- hand-written note',
      '- internal cleanup',
    ])

    const expected = [
      '## [1.2.0] - 0000-00-00',
      '',
      '### Added',
      '',
      '- add alpha',
      '- missing feature',
      '',
      '### Internal',
      '',
      '- internal cleanup',
    ].join('\n')

    assert.deepEqual(missingDerivedBullets(section, expected), [
      '- missing feature',
    ])
  })

  it('loadPendingRelease fails open for non-pending, private, invalid, or disabled repos', async t => {
    setupRepo(t, {
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- feat\n',
      vowenConfigJson: JSON.stringify({ release: { changelog: false } }),
    })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, { changelog: '## [1.1.0]\n' })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, {
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
    })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, { packageJson: '{bad json', changelog: '## [1.1.0]\n' })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, {
      packageJson: JSON.stringify({
        name: 'pkg',
        private: true,
        version: '1.1.0',
      }),
      changelog: '## [1.1.0]\n',
    })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, {
      packageJson: JSON.stringify({ name: 'pkg' }),
      changelog: '## [1.1.0]\n',
    })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, {
      lastTag: undefined,
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- x\n',
    })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, {
      lastTag: 'v1.1.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- x\n',
    })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, {
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- x\n',
      runCaptureHandler: async () => ({
        code: 0,
        stderr: '',
        stdout: 'v1.1.0\n',
      }),
    })
    assert.equal(await loadPendingRelease(), undefined)

    setupRepo(t, {
      lastTag: undefined,
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- x\n\n## [1.0.0]\n- prev\n',
    })
    const pending = await loadPendingRelease()
    assert.ok(pending)
    assert.equal(pending.version, '1.1.0')
    assert.equal(pending.tag, undefined)
  })

  it('hintedSectionFailure and missingBulletsMessage format expected diagnostics', () => {
    assert.equal(
      hintedSectionFailure({
        base: '1.2.0',
        hinted: '1.3.0',
        topVersion: '1.2.0',
        version: '1.3.0-beta.0',
      }),
      '',
    )
    assert.equal(
      hintedSectionFailure({
        base: '1.2.0',
        hinted: '1.3.0',
        topVersion: '1.3.0',
        version: '1.3.0-beta.0',
      }),
      '',
    )

    const behind = hintedSectionFailure({
      base: '1.2.0',
      hinted: '1.3.0',
      topVersion: '1.1.0',
      version: '1.3.0-beta.0',
    })
    assert.match(
      behind,
      /for 1\.1\.0, which is BEHIND the last release 1\.2\.0/,
    )

    const unparseable = hintedSectionFailure({
      base: '1.2.0',
      hinted: '1.3.0',
      topVersion: undefined,
      version: '1.3.0-beta.0',
    })
    assert.match(unparseable, /for an unparseable heading, which is BEHIND/)

    const msg = missingBulletsMessage({
      anchorLabel: 'tag v1.2.0',
      missing: ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'],
      version: '1.3.0',
    })
    assert.match(msg, /7 released commit\(s\) missing/)
    assert.match(msg, /- b5/)
    assert.ok(!msg.includes('- b6'))
  })

  it('runMain entrypoint covers fail-open early returns and catches thrown errors', async t => {
    const run = mockState.runMainCalls[0]!.fn

    setupRepo(t)
    await run()
    assert.equal(mockState.fails.length, 0)

    setupRepo(t, {
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [Unreleased]\n- note\n',
    })
    await run()
    assert.equal(mockState.fails.length, 0)

    setupRepo(t, {
      derivation: undefined,
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- note\n',
    })
    await run()
    assert.equal(mockState.fails.length, 0)

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.1.0', version: '1.1.0' },
        base: '1.1.0',
        commits: [],
        publishedVersion: '1.1.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- note\n',
    })
    await run()
    assert.equal(mockState.fails.length, 0)

    setupRepo(t, {
      deriveThrows: new Error('boom'),
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0]\n- note\n',
    })
    const caughtExit = await run()
    assert.equal(caughtExit, 0)
    assert.equal(mockState.errors.length, 1)
  })

  it('runMain entrypoint handles prerelease hints and top-section version mismatches', async t => {
    const run = mockState.runMainCalls[0]!.fn

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
        base: '1.0.0',
        commits: [],
        publishedVersion: '1.0.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0-beta.0' }),
      changelog: '## [1.0.0]\n- shipped\n',
    })
    await run()
    assert.equal(mockState.fails.length, 0)

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
        base: '1.0.0',
        commits: [],
        publishedVersion: '1.0.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0-beta.0' }),
      changelog: '## [0.9.0]\n- old\n',
    })
    await run()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /BEHIND the last release 1\.0\.0/)

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
        base: '1.0.0',
        commits: [],
        publishedVersion: '1.0.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.0.0]\n- old\n',
    })
    await run()
    assert.equal(process.exitCode, 1)
    assert.match(mockState.fails[0]!, /top CHANGELOG section is for 1\.0\.0/)

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
        base: '1.0.0',
        commits: [],
        publishedVersion: '1.0.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## Unknown\n- old\n',
    })
    await run()
    assert.equal(process.exitCode, 1)
    assert.match(
      mockState.fails[0]!,
      /top CHANGELOG section is for an unparseable heading/,
    )
  })

  it('runMain entrypoint verifies derived commits and flags missing bullets', async t => {
    const run = mockState.runMainCalls[0]!.fn
    const commits: ConventionalCommit[] = [
      {
        breaking: false,
        description: 'add cool thing',
        hash: '1234567890abcdef',
        scope: undefined,
        type: 'feat',
      },
    ]

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
        base: '1.0.0',
        commits: [],
        publishedVersion: '1.0.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({ name: 'pkg', version: '1.1.0' }),
      changelog: '## [1.1.0] - 2026-01-02\n\n- anything\n',
    })
    await run()
    assert.equal(mockState.fails.length, 0)

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
        base: '1.0.0',
        commits,
        publishedVersion: '1.0.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({
        name: 'pkg',
        repository: 'https://github.com/org/repo',
        version: '1.1.0',
      }),
      changelog: [
        '## [1.1.0] - 2026-01-02',
        '',
        '### Added',
        '',
        '- add cool thing',
        '- hand-written extra bullet',
      ].join('\n'),
    })
    await run()
    assert.equal(mockState.fails.length, 0)

    setupRepo(t, {
      derivation: {
        anchor: { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
        base: '1.0.0',
        commits,
        publishedVersion: '1.0.0',
      },
      lastTag: 'v1.0.0',
      packageJson: JSON.stringify({
        name: 'pkg',
        repository: { url: 'git+https://github.com/org/repo.git' },
        version: '1.1.0',
      }),
      changelog: '## [1.1.0] - 2026-01-02\n\n### Added\n\n- unrelated\n',
    })
    await run()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(
      mockState.fails[0]!,
      /missing commit-derived bullet\(s\) for the commits since tag v1\.0\.0/,
    )
  })
})
