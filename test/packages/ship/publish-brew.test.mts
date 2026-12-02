import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildSpec,
  compareSemver,
  dispatchPublishBrew,
  evaluateTapImmutability,
  extractFormulaVersion,
  formulaTapTag,
  publishBrew,
  renderFormula,
  verifyPublishedRelease,
  type PublishBrewDeps,
} from '../../../packages/ship/scripts/publish-brew.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const WORKFLOW_PATH = path.join(
  REPO_ROOT,
  'packages/ship/github/workflows/publish-brew.yml',
)

const SHA_1 = '1'.repeat(64)
const SHA_2 = '2'.repeat(64)

function makeFormula(tag: string, sha = SHA_1, desc?: string): string {
  return renderFormula(
    buildSpec(
      'aiah',
      tag,
      'aiahpkg/aiah',
      [`macos-arm=${sha}`],
      desc ? { desc } : undefined,
    ),
  )
}

function createFakeDeps(config: {
  releaseJson?: string | Error
  currentFormula?: string
  history?: Array<{ commit: string; content: string }>
  tapTagCommit?: string
  tapTagFormula?: string
  remotePrBranchFormula?: string
  existingOpenPr?: string
  formulaFileContent?: string
  env?: NodeJS.ProcessEnv
}) {
  const calls: Array<{
    cmd: string
    args: readonly string[]
    env?: NodeJS.ProcessEnv | undefined
  }> = []
  const logs: string[] = []
  const stdout: string[] = []
  const files = new Map<string, string>()

  if (config.currentFormula !== undefined) {
    files.set('/tmp/brew-tap-test/Formula/aiah.rb', config.currentFormula)
  }
  if (config.formulaFileContent !== undefined) {
    files.set('/tmp/attested/aiah.rb', config.formulaFileContent)
  }

  function handleFakeGitShow(spec: string): string {
    if (spec.startsWith('FETCH_HEAD:')) {
      if (config.remotePrBranchFormula === undefined) {
        throw new Error('not found')
      }
      return config.remotePrBranchFormula
    }
    if (
      config.tapTagCommit !== undefined &&
      spec.startsWith('aiah-v') &&
      config.tapTagFormula !== undefined
    ) {
      return config.tapTagFormula
    }
    const commit = spec.split(':')[0]
    const hit = (config.history ?? []).find(h => h.commit === commit)
    if (!hit) {
      throw new Error('not found')
    }
    return hit.content
  }

  function handleFakeGit(args: readonly string[]): string {
    const sub = args[0]
    if (sub === 'log') {
      return (config.history ?? []).map(h => h.commit).join('\n')
    }
    if (sub === 'show') {
      return handleFakeGitShow(args[1] ?? '')
    }
    if (sub === 'rev-parse') {
      if (config.tapTagCommit) {
        return config.tapTagCommit
      }
      throw new Error('no tag')
    }
    if (sub === 'ls-remote') {
      return config.remotePrBranchFormula !== undefined
        ? 'abcdef1234567890 refs/heads/brew/aiah-v0.2.0\n'
        : ''
    }
    return ''
  }

  function handleFakeGh(args: readonly string[]): string {
    if (args[0] === 'release' && args[1] === 'view') {
      if (config.releaseJson instanceof Error) {
        throw config.releaseJson
      }
      return (
        config.releaseJson ??
        JSON.stringify({
          tagName: args[2],
          isDraft: false,
          isImmutable: true,
          assets: [{ name: 'aiah-macos-arm64', digest: `sha256:${SHA_1}` }],
        })
      )
    }
    if (args[0] === 'pr' && args[1] === 'list') {
      return config.existingOpenPr ?? '[]'
    }
    return ''
  }

  const deps: PublishBrewDeps = {
    exec: (cmd, args, options) => {
      calls.push({ cmd, args: [...args], env: options?.env })
      if (cmd === 'gh') {
        return handleFakeGh(args)
      }
      if (cmd === 'git') {
        return handleFakeGit(args)
      }
      return ''
    },
    existsSync: p => files.has(p),
    mkdirSync: () => {},
    mkdtempSync: () => '/tmp/brew-tap-test',
    readFileSync: p => {
      const val = files.get(p)
      if (val === undefined) {
        throw new Error(`ENOENT: ${p}`)
      }
      return val
    },
    rmSync: () => {},
    writeFileSync: (p, content) => {
      files.set(p, content)
    },
    log: msg => logs.push(msg),
    writeStdout: text => stdout.push(text),
    env: config.env ?? {},
  }

  return { calls, deps, files, logs, stdout }
}

describe('publish-brew immutable release helpers', () => {
  it('compares SemVer 2.0 versions including prereleases and build metadata', () => {
    assert.equal(compareSemver('0.2.0', '0.1.9'), 1)
    assert.equal(compareSemver('0.1.9', '0.2.0'), -1)
    assert.equal(compareSemver('1.0.0', '1.0.0'), 0)
    assert.equal(compareSemver('1.0.0', '1.0.0-rc.1'), 1)
    assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1)
    assert.equal(compareSemver('1.0.0-rc.10', '1.0.0-rc.2'), 1)
    assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1)
    assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1)
    assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2'), 0)
    assert.equal(compareSemver('1.0.0-01', '1.0.0-1'), 0)
    assert.equal(compareSemver('1.0.0-1', '1.0.0-01'), 0)
    assert.equal(
      compareSemver('1.0.0-20261214123456789012', '1.0.0-20261214123456789011'),
      1,
    )
    assert.throws(
      () => compareSemver('not-a-semver', '1.0.0'),
      /invalid semver/,
    )
    assert.throws(() => compareSemver('1.0.0', 'bad'), /invalid semver/)
  })

  it('extracts formula version and builds tap marker tag names', () => {
    const formula = makeFormula('v0.2.0')
    assert.equal(extractFormulaVersion(formula), '0.2.0')
    assert.equal(extractFormulaVersion('class Foo < Formula\nend\n'), undefined)
    assert.equal(formulaTapTag('aiah', 'v0.2.0'), 'aiah-v0.2.0')
  })

  it('enforces point-of-no-return and burn-forward rules in evaluateTapImmutability', () => {
    const v010 = makeFormula('v0.1.0', SHA_1)
    const v020a = makeFormula('v0.2.0', SHA_1)
    const v020b = makeFormula('v0.2.0', SHA_2)
    const v020rc1 = makeFormula('v0.2.0-rc.1', SHA_1)
    const v030 = makeFormula('v0.3.0', SHA_1)

    // First release on empty tap -> publish
    assert.deepEqual(
      evaluateTapImmutability({
        name: 'aiah',
        tag: 'v0.2.0',
        version: '0.2.0',
        tap: 'aiahpkg/homebrew-tap',
        newFormula: v020a,
        currentFormula: undefined,
        historicalFormulasForVersion: [],
        existingTapTagCommit: undefined,
        existingTapTagFormula: undefined,
      }),
      { action: 'publish' },
    )

    // Monotonic upgrade v0.1.0 -> v0.2.0 and prerelease -> stable -> publish
    assert.deepEqual(
      evaluateTapImmutability({
        name: 'aiah',
        tag: 'v0.2.0',
        version: '0.2.0',
        tap: 'aiahpkg/homebrew-tap',
        newFormula: v020a,
        currentFormula: v010,
        historicalFormulasForVersion: [],
        existingTapTagCommit: undefined,
        existingTapTagFormula: undefined,
      }),
      { action: 'publish' },
    )
    assert.deepEqual(
      evaluateTapImmutability({
        name: 'aiah',
        tag: 'v0.2.0',
        version: '0.2.0',
        tap: 'aiahpkg/homebrew-tap',
        newFormula: v020a,
        currentFormula: v020rc1,
        historicalFormulasForVersion: [],
        existingTapTagCommit: undefined,
        existingTapTagFormula: undefined,
      }),
      { action: 'publish' },
    )

    // Exact same formula live on main with tag -> idempotent noop (no tag needed)
    assert.deepEqual(
      evaluateTapImmutability({
        name: 'aiah',
        tag: 'v0.2.0',
        version: '0.2.0',
        tap: 'aiahpkg/homebrew-tap',
        newFormula: v020a,
        currentFormula: v020a,
        historicalFormulasForVersion: [
          { commit: 'abc123456789', content: v020a },
        ],
        existingTapTagCommit: 'abc123456789',
        existingTapTagFormula: v020a,
      }),
      { action: 'noop', needsTag: false },
    )

    // Exact same formula live on main without tag -> noop with needsTag: true
    assert.deepEqual(
      evaluateTapImmutability({
        name: 'aiah',
        tag: 'v0.2.0',
        version: '0.2.0',
        tap: 'aiahpkg/homebrew-tap',
        newFormula: v020a,
        currentFormula: v020a,
        historicalFormulasForVersion: [
          { commit: 'abc123456789', content: v020a },
        ],
        existingTapTagCommit: undefined,
        existingTapTagFormula: undefined,
      }),
      { action: 'noop', needsTag: true },
    )

    // Same version on main with different sha256 -> REJECT (burned)
    const burnedSame = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.2.0',
      version: '0.2.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v020b,
      currentFormula: v020a,
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    })
    assert.equal(burnedSame.action, 'reject')
    assert.equal(burnedSame.code, 'burned')
    assert.match(burnedSame.reason ?? '', /point of no return and burned/)

    // Downgrade v0.3.0 -> v0.2.0 -> REJECT (downgrade)
    const downgrade = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.2.0',
      version: '0.2.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v020a,
      currentFormula: v030,
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    })
    assert.equal(downgrade.action, 'reject')
    assert.equal(downgrade.code, 'downgrade')
    assert.match(downgrade.reason ?? '', /strictly forward-only/)

    // Previously published v0.2.0 reverted back to v0.1.0 on main -> REJECT (burned)
    const burnedRevertedSame = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.2.0',
      version: '0.2.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v020a,
      currentFormula: v010,
      historicalFormulasForVersion: [
        { commit: 'deadbeef1234', content: v020a },
      ],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    })
    assert.equal(burnedRevertedSame.action, 'reject')
    assert.equal(burnedRevertedSame.code, 'burned')
    assert.match(
      burnedRevertedSame.reason ?? '',
      /previously published and reverted/,
    )

    // Previously published v0.2.0 in history with different bytes -> REJECT (burned)
    const burnedHistoryDiff = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.2.0',
      version: '0.2.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v020b,
      currentFormula: v010,
      historicalFormulasForVersion: [
        { commit: 'deadbeef1234', content: v020a },
      ],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    })
    assert.equal(burnedHistoryDiff.action, 'reject')
    assert.equal(burnedHistoryDiff.code, 'burned')

    // Existing tap tag with different formula -> REJECT (burned)
    const burnedTagDiff = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.2.0',
      version: '0.2.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v020b,
      currentFormula: v010,
      historicalFormulasForVersion: [],
      existingTapTagCommit: 'cafebabe1234',
      existingTapTagFormula: v020a,
    })
    assert.equal(burnedTagDiff.action, 'reject')
    assert.equal(burnedTagDiff.code, 'burned')
    assert.match(burnedTagDiff.reason ?? '', /already tagged/)

    // Existing tap tag matching formula, but main reverted to v0.1.0 -> REJECT (burned)
    const burnedTagReverted = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.2.0',
      version: '0.2.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v020a,
      currentFormula: v010,
      historicalFormulasForVersion: [],
      existingTapTagCommit: 'cafebabe1234',
      existingTapTagFormula: v020a,
    })
    assert.equal(burnedTagReverted.action, 'reject')
    assert.equal(burnedTagReverted.code, 'burned')

    // Invalid existing formula without version -> REJECT (invalid)
    const invalidExisting = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.2.0',
      version: '0.2.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v020a,
      currentFormula: 'class Aiah < Formula\nend\n',
      historicalFormulasForVersion: [],
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    })
    assert.equal(invalidExisting.action, 'reject')
    assert.equal(invalidExisting.code, 'invalid')

    // Invalid non-SemVer existing formula version -> REJECT (invalid), never throws
    assert.equal(
      evaluateTapImmutability({
        name: 'aiah',
        tag: 'v0.2.0',
        version: '0.2.0',
        tap: 'aiahpkg/homebrew-tap',
        newFormula: v020a,
        currentFormula: 'class Aiah < Formula\n  version "not-semver"\nend\n',
        historicalFormulasForVersion: [],
        existingTapTagCommit: undefined,
        existingTapTagFormula: undefined,
      }).code,
      'invalid',
    )

    // Historical highest version blocks gap-filling downgrade and stale noop even after revert
    const revertedGap = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.1.5',
      version: '0.1.5',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: makeFormula('v0.1.5', SHA_1),
      currentFormula: v010,
      historicalFormulasForVersion: [],
      highestPublishedVersion: '0.2.0',
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    })
    assert.equal(revertedGap.action, 'reject')
    assert.equal(revertedGap.code, 'downgrade')

    const revertedStaleNoop = evaluateTapImmutability({
      name: 'aiah',
      tag: 'v0.1.0',
      version: '0.1.0',
      tap: 'aiahpkg/homebrew-tap',
      newFormula: v010,
      currentFormula: v010,
      historicalFormulasForVersion: [{ commit: '111111111111', content: v010 }],
      highestPublishedVersion: '0.2.0',
      existingTapTagCommit: undefined,
      existingTapTagFormula: undefined,
    })
    assert.equal(revertedStaleNoop.action, 'reject')
    assert.equal(revertedStaleNoop.code, 'downgrade')
  })

  it('verifies upstream published GitHub Release and asset digests', () => {
    const spec = buildSpec('aiah', 'v0.2.0', 'aiahpkg/aiah', [
      `macos-arm=${SHA_1}`,
    ])

    // Valid published release
    verifyPublishedRelease('aiahpkg/aiah', 'v0.2.0', spec.assets, {
      tagName: 'v0.2.0',
      isDraft: false,
      isImmutable: true,
      assets: [{ name: 'aiah-macos-arm64', digest: `sha256:${SHA_1}` }],
    })

    // Missing release
    assert.throws(
      () =>
        verifyPublishedRelease(
          'aiahpkg/aiah',
          'v0.2.0',
          spec.assets,
          undefined,
        ),
      /does not exist/,
    )

    // Draft release
    assert.throws(
      () =>
        verifyPublishedRelease('aiahpkg/aiah', 'v0.2.0', spec.assets, {
          tagName: 'v0.2.0',
          isDraft: true,
        }),
      /still a DRAFT/,
    )

    // Missing asset
    assert.throws(
      () =>
        verifyPublishedRelease('aiahpkg/aiah', 'v0.2.0', spec.assets, {
          tagName: 'v0.2.0',
          isDraft: false,
          assets: [],
        }),
      /missing from published GitHub Release/,
    )

    // Digest mismatch
    assert.throws(
      () =>
        verifyPublishedRelease('aiahpkg/aiah', 'v0.2.0', spec.assets, {
          tagName: 'v0.2.0',
          isDraft: false,
          assets: [{ name: 'aiah-macos-arm64', digest: `sha256:${SHA_2}` }],
        }),
      /SHA-256 mismatch/,
    )

    // Mutable release (isImmutable === false) rejected
    assert.throws(
      () =>
        verifyPublishedRelease('aiahpkg/aiah', 'v0.2.0', spec.assets, {
          tagName: 'v0.2.0',
          isDraft: false,
          isImmutable: false,
          assets: [{ name: 'aiah-macos-arm64', digest: `sha256:${SHA_1}` }],
        }),
      /NOT immutable/,
    )

    // Missing release.assets array fails closed
    assert.throws(
      () =>
        verifyPublishedRelease('aiahpkg/aiah', 'v0.2.0', spec.assets, {
          tagName: 'v0.2.0',
          isDraft: false,
          isImmutable: true,
        }),
      /returned no asset metadata/,
    )
  })
})

describe('publishBrew end-to-end orchestration', () => {
  it('push mode verifies release, commits to main, and pushes immutable marker tag without --force', async () => {
    const { calls, deps } = createFakeDeps({
      currentFormula: makeFormula('v0.1.0', SHA_1),
      env: { GH_TOKEN: 'tap-token', RELEASE_GH_TOKEN: 'source-token' },
    })
    const res = await publishBrew(
      {
        apply: true,
        license: 'MIT',
        name: 'aiah',
        pr: false,
        releaseRepo: 'aiahpkg/aiah',
        shas: [`macos-arm=${SHA_1}`],
        tag: 'v0.2.0',
        tap: 'aiahpkg/homebrew-tap',
      },
      deps,
    )
    assert.equal(res.action, 'push')

    const releaseView = calls.find(
      c => c.cmd === 'gh' && c.args[0] === 'release' && c.args[1] === 'view',
    )
    assert.ok(releaseView)
    assert.equal(releaseView.env?.['GH_TOKEN'], 'source-token')

    const cloneCall = calls.find(c => c.cmd === 'git' && c.args[0] === 'clone')
    assert.ok(cloneCall)
    assert.equal(cloneCall.args.includes('--depth'), false)

    assert.ok(
      calls.some(
        c =>
          c.cmd === 'git' &&
          c.args[0] === 'tag' &&
          c.args[1] === '-a' &&
          c.args[2] === 'aiah-v0.2.0',
      ),
    )
    assert.ok(
      calls.some(
        c =>
          c.cmd === 'git' &&
          c.args[0] === 'push' &&
          c.args[1] === 'origin' &&
          c.args[2] === 'aiah-v0.2.0',
      ),
    )
    assert.equal(
      calls.some(
        c =>
          c.args.includes('--force') ||
          c.args.includes('--force-with-lease') ||
          c.args.includes('-f'),
      ),
      false,
    )
  })

  it('push mode refuses burned version before committing or pushing', async () => {
    const { calls, deps } = createFakeDeps({
      currentFormula: makeFormula('v0.2.0', SHA_2),
    })
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.2.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          deps,
        ),
      /point of no return and burned/,
    )
    assert.equal(
      calls.some(
        c =>
          c.cmd === 'git' && (c.args[0] === 'commit' || c.args[0] === 'push'),
      ),
      false,
    )
  })

  it('verifies --formula-file matches rendered bytes and rejects tampering', async () => {
    const valid = makeFormula('v0.2.0', SHA_1)
    const { deps: okDeps } = createFakeDeps({ formulaFileContent: valid })
    const res = await publishBrew(
      {
        apply: false,
        formulaFile: '/tmp/attested/aiah.rb',
        license: 'MIT',
        name: 'aiah',
        pr: false,
        releaseRepo: 'aiahpkg/aiah',
        shas: [`macos-arm=${SHA_1}`],
        tag: 'v0.2.0',
      },
      okDeps,
    )
    assert.equal(res.action, 'render')

    const { deps: badDeps } = createFakeDeps({
      formulaFileContent: `${valid}\n# tampered\n`,
    })
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: false,
            formulaFile: '/tmp/attested/aiah.rb',
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.2.0',
          },
          badDeps,
        ),
      /does not match the freshly rendered formula/,
    )
  })

  it('pr mode opens PR with point-of-no-return note and refuses overwriting diverged staged PR branch', async () => {
    const { calls, deps } = createFakeDeps({
      currentFormula: makeFormula('v0.1.0', SHA_1),
    })
    const res = await publishBrew(
      {
        apply: true,
        license: 'MIT',
        name: 'aiah',
        pr: true,
        releaseRepo: 'aiahpkg/aiah',
        shas: [`macos-arm=${SHA_1}`],
        tag: 'v0.2.0',
        tap: 'aiahpkg/homebrew-tap',
      },
      deps,
    )
    assert.equal(res.action, 'pr')
    assert.equal(
      calls.some(c => c.args.includes('--force-with-lease')),
      false,
    )
    const prCreate = calls.find(
      c => c.cmd === 'gh' && c.args[0] === 'pr' && c.args[1] === 'create',
    )
    assert.ok(prCreate)
    assert.match(prCreate.args.join(' '), /Point of no return/i)

    // Diverged existing PR branch refuses instead of force-pushing
    const { deps: divergedDeps } = createFakeDeps({
      currentFormula: makeFormula('v0.1.0', SHA_1),
      remotePrBranchFormula: makeFormula('v0.2.0', SHA_2),
    })
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: true,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.2.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          divergedDeps,
        ),
      /Refusing to force-overwrite a staged release branch/,
    )
  })
  it('validates anchored tag, formula name, repo slugs, duplicate sha platforms, and API error distinction', async () => {
    const { deps } = createFakeDeps({})
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: false,
            license: 'MIT',
            name: '../evil',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.2.0',
          },
          deps,
        ),
      /--name must match/,
    )
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: false,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.2.0 garbage',
          },
          deps,
        ),
      /--tag must look like vX\.Y\.Z/,
    )
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: false,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`, `macos-arm=${SHA_2}`],
            tag: 'v0.2.0',
          },
          deps,
        ),
      /duplicate --sha platform/,
    )

    // Auth/network error from gh release view is propagated instead of misreported as missing release
    const { deps: authErrDeps } = createFakeDeps({
      releaseJson: new Error('HTTP 401: Bad credentials'),
    })
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.2.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          authErrDeps,
        ),
      /Failed to inspect GitHub Release v0\.2\.0.*401/,
    )

    // 404 / release not found reports missing release cleanly
    const { deps: notFoundDeps } = createFakeDeps({
      releaseJson: new Error('release not found'),
    })
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.2.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          notFoundDeps,
        ),
      /does not exist/,
    )
  })
})

describe('publish-brew.yml workflow immutability contract', () => {
  it('enforces immutable-release, fail-closed, and least-privilege invariants', () => {
    const yml = readFileSync(WORKFLOW_PATH, 'utf8')
    assert.match(yml, /^concurrency:/m)
    assert.match(yml, /cancel-in-progress:\s*false/)
    assert.match(yml, /timeout-minutes:\s*\d+/)
    assert.doesNotMatch(yml, /^\s+contents:\s*write/m)
    assert.doesNotMatch(yml, /gh release upload/)
    assert.doesNotMatch(yml, /--clobber/)
    assert.doesNotMatch(yml, /continue-on-error/)
    assert.match(yml, /gh release view "\$TAG"/)
    assert.match(yml, /data\.isDraft !== false/)
    assert.match(yml, /data\.isImmutable === false/)
    assert.match(yml, /unknown json field/i)
    assert.match(yml, /Array\.isArray\(refData\)/)
    assert.match(
      yml,
      /actions\/upload-artifact@330a01c490aca151604b8cf639adc76d48f6c5d4/,
    )
    assert.match(
      yml,
      /name: Attest formula build provenance\s*\n\s*if: inputs\.dry_run != true/,
    )
    assert.match(yml, /RELEASE_GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/)
    assert.match(yml, /--formula-file/)
    // Ensure no ${{ inputs.* }} is directly interpolated inside any run: block
    const runBlocks = yml.match(/run:\s*\|\n(?:\s{10,}.*\n)*/g) ?? []
    assert.ok(runBlocks.length >= 4)
    for (const block of runBlocks) {
      assert.doesNotMatch(
        block,
        /\$\{\{\s*inputs\./,
        `run block must not interpolate inputs directly:\n${block}`,
      )
    }
  })
})

describe('publishBrew real-git tap integration', () => {
  it('enforces immutable marker tags, idempotency, burned versions, revert-burn, and downgrades against a real git tap', async t => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'brew-real-git-'))
    t.after(() => rmSync(tmp, { recursive: true, force: true }))

    const bareTap = path.join(tmp, 'homebrew-tap.git')
    const seed = path.join(tmp, 'seed')
    const gitTestEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
    }
    execFileSync('git', ['init', '--bare', '-b', 'main', bareTap], {
      env: gitTestEnv,
      stdio: 'pipe',
    })
    execFileSync('git', ['clone', bareTap, seed], {
      env: gitTestEnv,
      stdio: 'pipe',
    })
    execFileSync('git', ['config', 'user.name', 'Test'], {
      cwd: seed,
      env: gitTestEnv,
    })
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], {
      cwd: seed,
      env: gitTestEnv,
    })
    mkdirSync(path.join(seed, 'Formula'), { recursive: true })
    writeFileSync(path.join(seed, 'Formula', '.gitkeep'), '')
    execFileSync('git', ['add', '.'], { cwd: seed, env: gitTestEnv })
    execFileSync('git', ['commit', '-m', 'init tap'], {
      cwd: seed,
      env: gitTestEnv,
    })
    execFileSync('git', ['push', 'origin', 'main'], {
      cwd: seed,
      env: gitTestEnv,
    })

    const makeRealGitDeps = (releaseSha: string): PublishBrewDeps => ({
      exec: (cmd, args, options) => {
        if (cmd === 'gh' && args[0] === 'release' && args[1] === 'view') {
          return JSON.stringify({
            tagName: args[2],
            isDraft: false,
            isImmutable: true,
            assets: [
              { name: 'aiah-macos-arm64', digest: `sha256:${releaseSha}` },
            ],
          })
        }
        const rewrittenArgs = args.map(a =>
          a === 'https://github.com/aiahpkg/homebrew-tap.git' ? bareTap : a,
        )
        const env = {
          ...gitTestEnv,
          GIT_AUTHOR_NAME: 'Test Bot',
          GIT_AUTHOR_EMAIL: 'bot@example.invalid',
          GIT_COMMITTER_NAME: 'Test Bot',
          GIT_COMMITTER_EMAIL: 'bot@example.invalid',
        }
        if (options?.capture) {
          return execFileSync(cmd, rewrittenArgs, {
            cwd: options.cwd,
            encoding: 'utf8',
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
        }
        execFileSync(cmd, rewrittenArgs, {
          cwd: options?.cwd,
          env,
          stdio: 'pipe',
        })
        return ''
      },
      existsSync,
      mkdirSync: (d, opts) => mkdirSync(d, opts),
      mkdtempSync,
      readFileSync: (p, enc) => readFileSync(p, enc),
      rmSync: (d, opts) => rmSync(d, opts),
      writeFileSync: (p, content, enc) => writeFileSync(p, content, enc),
      log: () => {},
      writeStdout: () => {},
      env: {},
    })

    // 1. First publish v0.1.0 -> lands on main and creates tag aiah-v0.1.0
    const first = await publishBrew(
      {
        apply: true,
        license: 'MIT',
        name: 'aiah',
        pr: false,
        releaseRepo: 'aiahpkg/aiah',
        shas: [`macos-arm=${SHA_1}`],
        tag: 'v0.1.0',
        tap: 'aiahpkg/homebrew-tap',
      },
      makeRealGitDeps(SHA_1),
    )
    assert.equal(first.action, 'push')
    const tagsAfterFirst = execFileSync('git', ['tag', '-l'], {
      cwd: bareTap,
      encoding: 'utf8',
    }).trim()
    assert.equal(tagsAfterFirst, 'aiah-v0.1.0')

    // 2. Idempotent retry of v0.1.0 with exact same SHA -> noop
    const retry = await publishBrew(
      {
        apply: true,
        license: 'MIT',
        name: 'aiah',
        pr: false,
        releaseRepo: 'aiahpkg/aiah',
        shas: [`macos-arm=${SHA_1}`],
        tag: 'v0.1.0',
        tap: 'aiahpkg/homebrew-tap',
      },
      makeRealGitDeps(SHA_1),
    )
    assert.equal(retry.action, 'noop')

    // 3. Attempting to overwrite v0.1.0 with different SHA -> BURNED rejection
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_2}`],
            tag: 'v0.1.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          makeRealGitDeps(SHA_2),
        ),
      /burned/,
    )

    // 4. Bump forward to v0.2.0 -> succeeds and creates tag aiah-v0.2.0
    const second = await publishBrew(
      {
        apply: true,
        license: 'MIT',
        name: 'aiah',
        pr: false,
        releaseRepo: 'aiahpkg/aiah',
        shas: [`macos-arm=${SHA_2}`],
        tag: 'v0.2.0',
        tap: 'aiahpkg/homebrew-tap',
      },
      makeRealGitDeps(SHA_2),
    )
    assert.equal(second.action, 'push')

    // 5. Downgrade back to v0.1.0 -> rejected
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.1.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          makeRealGitDeps(SHA_1),
        ),
      /strictly forward-only/,
    )

    // 6. Even if someone manually reverts v0.2.0 on main (and deletes the tag),
    //    git history still remembers v0.2.0 and blocks re-publishing it!
    execFileSync('git', ['pull', 'origin', 'main'], {
      cwd: seed,
      env: gitTestEnv,
      stdio: 'pipe',
    })
    execFileSync('git', ['revert', '--no-edit', 'HEAD'], {
      cwd: seed,
      env: gitTestEnv,
      stdio: 'pipe',
    })
    execFileSync('git', ['push', 'origin', 'main'], {
      cwd: seed,
      env: gitTestEnv,
      stdio: 'pipe',
    })
    execFileSync('git', ['tag', '-d', 'aiah-v0.2.0'], {
      cwd: bareTap,
      env: gitTestEnv,
      stdio: 'pipe',
    })

    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_2}`],
            tag: 'v0.2.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          makeRealGitDeps(SHA_2),
        ),
      /previously published and reverted/,
    )

    // 7. After reverting v0.2.0 back to v0.1.0, gap-filling v0.1.5 AND
    //    re-accepting stale v0.1.0 are BOTH rejected as downgrades past v0.2.0!
    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.1.5',
            tap: 'aiahpkg/homebrew-tap',
          },
          makeRealGitDeps(SHA_1),
        ),
      /already published newer version v0\.2\.0/,
    )

    await assert.rejects(
      () =>
        publishBrew(
          {
            apply: true,
            license: 'MIT',
            name: 'aiah',
            pr: false,
            releaseRepo: 'aiahpkg/aiah',
            shas: [`macos-arm=${SHA_1}`],
            tag: 'v0.1.0',
            tap: 'aiahpkg/homebrew-tap',
          },
          makeRealGitDeps(SHA_1),
        ),
      /already published newer version v0\.2\.0/,
    )

    // 8. Only bumping forward past burned v0.2.0 (to v0.2.1) succeeds!
    const forwardAfterBurn = await publishBrew(
      {
        apply: true,
        license: 'MIT',
        name: 'aiah',
        pr: false,
        releaseRepo: 'aiahpkg/aiah',
        shas: [`macos-arm=${SHA_2}`],
        tag: 'v0.2.1',
        tap: 'aiahpkg/homebrew-tap',
      },
      makeRealGitDeps(SHA_2),
    )
    assert.equal(forwardAfterBurn.action, 'push')
    const tagsAfterBurn = execFileSync('git', ['tag', '-l'], {
      cwd: bareTap,
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
    assert.ok(tagsAfterBurn.includes('aiah-v0.2.1'))
  })
})

describe('publish-brew CLI routing and metadata', () => {
  const scriptPath = path.join(
    REPO_ROOT,
    'packages/ship/scripts/publish-brew.mts',
  )

  it('handles leading -- before --describe --json and rejects invalid --mode or render flags without --sha', () => {
    const metaOut = execFileSync(
      process.execPath,
      [scriptPath, '--', '--describe', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    const meta = JSON.parse(metaOut) as { name: string; json: string }
    assert.equal(meta.name, 'publish-brew.mts')
    assert.equal(meta.json, 'native')

    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [scriptPath, '--mode', 'bogus', '--dry-run', '--json'],
          {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        ),
      error => {
        const out = String((error as { stdout?: string }).stdout ?? '')
        return out.includes('"ok": false') && out.includes('--mode must be')
      },
    )

    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            scriptPath,
            '--name',
            'aiah',
            '--tag',
            'v0.2.3',
            '--out',
            '/tmp/aiah.rb',
          ],
          {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        ),
      error => {
        const err = String((error as { stderr?: string }).stderr ?? '')
        return err.includes('at least one --sha')
      },
    )
  })

  it('renderFormula uses #{bin}/${spec.name} and dispatchPublishBrew defaults workflowDryRun safely', () => {
    const formula = renderFormula({
      name: 'aiah',
      desc: 'Aiah CLI',
      homepage: 'https://github.com/aiahpkg/aiah',
      version: '0.2.4',
      tag: 'v0.2.4',
      license: 'MIT',
      releaseRepo: 'aiahpkg/aiah',
      assets: [
        {
          os: 'macos',
          arch: 'arm64',
          assetName: 'aiah-macos-arm64',
          sha256: 'a'.repeat(64),
        },
      ],
    })
    assert.ok(formula.includes('shell_output("#{bin}/aiah --help")'))
    assert.ok(!formula.includes('bin.children.first'))

    const noTap = dispatchPublishBrew({
      name: 'aiah',
      tag: 'v0.2.4',
      releaseRepo: 'aiahpkg/aiah',
      dryRun: true,
      root: REPO_ROOT,
    })
    assert.equal(noTap.workflowDryRun, true)
    assert.ok(noTap.plannedCommand.includes('dry_run=true'))

    const withTap = dispatchPublishBrew(
      {
        name: 'aiah',
        tag: 'v0.2.4',
        releaseRepo: 'aiahpkg/aiah',
        tap: 'aiahpkg/homebrew-tap',
        dryRun: false,
        root: REPO_ROOT,
      },
      {
        readText: () => JSON.stringify({ name: 'aiah', version: '0.2.4' }),
        run: () => '',
      },
    )
    assert.equal(withTap.workflowDryRun, false)
    assert.ok(withTap.plannedCommand.includes('dry_run=false'))

    const withTapDry = dispatchPublishBrew({
      name: 'aiah',
      tag: 'v0.2.4',
      releaseRepo: 'aiahpkg/aiah',
      tap: 'aiahpkg/homebrew-tap',
      workflowDryRun: true,
      dryRun: true,
      root: REPO_ROOT,
    })
    assert.equal(withTapDry.workflowDryRun, true)
    assert.ok(withTapDry.plannedCommand.includes('dry_run=true'))
  })
})
