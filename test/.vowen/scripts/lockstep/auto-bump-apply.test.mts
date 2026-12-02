import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  applyBump,
  classifyTarget,
  gitmodulesBlockName,
  gitmodulesLabelForTag,
  gitmodulesRead,
  isSuspectBackward,
  verifyBumpInputs,
  writePinnedFields,
} from '../../../../.vowen/scripts/lockstep/auto-bump-apply.mts'
import {
  lockstepVerificationContext,
  lockstepVerificationReportPath,
} from '../../../../.vowen/scripts/lockstep/candidate/verify.mts'
import type { LockstepVerificationReport } from '../../../../.vowen/scripts/lockstep/candidate/verify.mts'
import { readManifest } from '../../../../.vowen/scripts/lockstep/manifest.mts'
import type { Manifest } from '../../../../.vowen/scripts/lockstep/types.mts'
import { hashLockstepInputs } from '../../../../.vowen/scripts/lockstep/verification/inputs.mts'
import type { LockstepVerification } from '../../../../.vowen/scripts/lockstep/verification/schema.mts'

interface FixtureCommits {
  v1: string
  v2: string
  head: string
  oldUnrelated: string
}

interface FixtureRepo {
  root: string
  repoDir: string
  originDir: string
  submodulePath: string
  submoduleDir: string
  manifestPath: string
  commits: FixtureCommits
}

function runGitChecked(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): string {
  const result = spawnSync('git', args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: 'utf8',
  })
  assert.equal(
    result.error,
    undefined,
    `git ${args.join(' ')} error: ${String(result.error)}`,
  )
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} exited ${result.status}: ${result.stderr}`,
  )
  return result.stdout.trim()
}

function commitWithDate(
  cwd: string,
  file: string,
  content: string,
  message: string,
  isoDate: string,
): string {
  writeFileSync(path.join(cwd, file), content, 'utf8')
  runGitChecked(cwd, ['add', file])
  runGitChecked(cwd, ['commit', '-m', message], {
    GIT_AUTHOR_DATE: isoDate,
    GIT_COMMITTER_DATE: isoDate,
  })
  return runGitChecked(cwd, ['rev-parse', 'HEAD'])
}

function writeHashStub(repoDir: string, fail: boolean): string {
  const stubPath = path.join(repoDir, '.vowen/scripts/gitmodules/hash.mts')
  mkdirSync(path.dirname(stubPath), { recursive: true })
  const argsLogPath = path.join(repoDir, '.hash-stub-args.json')
  const script = fail
    ? `import process from 'node:process'\nprocess.stderr.write('simulated hash failure\\n')\nprocess.exit(2)\n`
    : `import { writeFileSync } from 'node:fs'\nimport process from 'node:process'\nwriteFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(process.argv.slice(2)))\n`
  writeFileSync(stubPath, script, 'utf8')
  return argsLogPath
}

function createFixtureRepo(
  t: test.TestContext,
  options: {
    failHashStub?: boolean
    includeBranchConfig?: boolean
    omitGitmodules?: boolean
    pinnedTag?: string
    withGitlink?: boolean
  } = {},
): FixtureRepo {
  const root = mkdtempSync(path.join(os.tmpdir(), 'auto-bump-apply-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const originDir = path.join(root, 'origin.git')
  mkdirSync(originDir, { recursive: true })
  runGitChecked(originDir, ['init', '--bare', '--initial-branch=main'])

  const builderDir = path.join(root, 'builder')
  mkdirSync(builderDir, { recursive: true })
  runGitChecked(builderDir, ['init', '--initial-branch=main'])
  runGitChecked(builderDir, ['config', 'user.name', 'Test'])
  runGitChecked(builderDir, ['config', 'user.email', 'test@example.com'])
  runGitChecked(builderDir, ['config', 'commit.gpgsign', 'false'])
  runGitChecked(builderDir, ['config', 'tag.gpgsign', 'false'])

  const v1 = commitWithDate(
    builderDir,
    'version.txt',
    '1.0.0\n',
    'release v1.0.0',
    '2025-01-10T00:00:00Z',
  )
  runGitChecked(builderDir, ['tag', 'v1.0.0'])

  const v2 = commitWithDate(
    builderDir,
    'version.txt',
    '1.1.0\n',
    'release v1.1.0',
    '2025-01-15T00:00:00Z',
  )
  runGitChecked(builderDir, ['tag', 'v1.1.0'])

  const head = commitWithDate(
    builderDir,
    'version.txt',
    '1.1.1-dev\n',
    'untagged head',
    '2025-01-20T00:00:00Z',
  )

  runGitChecked(builderDir, ['checkout', '--orphan', 'old-unrelated'])
  runGitChecked(builderDir, ['rm', '-rf', '--ignore-unmatch', '.'])
  const oldUnrelated = commitWithDate(
    builderDir,
    'old.txt',
    'old\n',
    'old unrelated commit',
    '2024-01-01T00:00:00Z',
  )
  runGitChecked(builderDir, ['tag', 'v0.1.0-old', oldUnrelated])
  runGitChecked(builderDir, ['checkout', 'main'])

  runGitChecked(builderDir, ['remote', 'add', 'origin', originDir])
  runGitChecked(builderDir, ['push', 'origin', 'main', '--tags'])

  const repoDir = path.join(root, 'repo')
  mkdirSync(repoDir, { recursive: true })
  runGitChecked(repoDir, ['init', '--initial-branch=main'])
  runGitChecked(repoDir, ['config', 'user.name', 'Test'])
  runGitChecked(repoDir, ['config', 'user.email', 'test@example.com'])
  runGitChecked(repoDir, ['config', 'commit.gpgsign', 'false'])
  runGitChecked(repoDir, ['config', 'tag.gpgsign', 'false'])

  const submodulePath = 'deps/pkg'
  const submoduleDir = path.join(repoDir, submodulePath)
  mkdirSync(path.dirname(submoduleDir), { recursive: true })
  runGitChecked(repoDir, ['clone', originDir, submodulePath])
  runGitChecked(submoduleDir, ['checkout', '--quiet', v1])

  writeHashStub(repoDir, options.failHashStub ?? false)

  if (!options.omitGitmodules) {
    const branchLine =
      options.includeBranchConfig === false ? '' : '\tbranch = v1.0.0\n'
    writeFileSync(
      path.join(repoDir, '.gitmodules'),
      `[submodule "pkg"]\n\tpath = ${submodulePath}\n\turl = https://github.com/example/pkg.git\n${branchLine}\tref = ${v1}\n`,
      'utf8',
    )
  }

  const manifestPath = path.join(repoDir, 'lockstep.json')
  const manifest: Manifest = {
    upstreams: {
      pkg: {
        submodule: submodulePath,
        repo: 'https://github.com/example/pkg',
      },
      'no-sub': {
        submodule: '',
        repo: 'https://github.com/example/no-sub',
      },
    },
    rows: [
      {
        kind: 'file-fork',
        id: 'other-kind',
        upstream: 'pkg',
        upstream_path: 'version.txt',
        local: 'version.txt',
        forked_at_sha: v1,
        deviations: ['local test'],
      },
      {
        kind: 'version-pin',
        id: 'pkg-pin',
        upstream: 'pkg',
        pinned_sha: v1,
        ...(options.pinnedTag === undefined
          ? {}
          : { pinned_tag: options.pinnedTag }),
        upgrade_policy: 'track-latest',
      },
      {
        kind: 'version-pin',
        id: 'no-sub-pin',
        upstream: 'no-sub',
        pinned_tag: 'v1.0.0',
        upgrade_policy: 'track-latest',
      },
    ],
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  if (options.withGitlink) {
    runGitChecked(repoDir, [
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${v1},${submodulePath}`,
    ])
  } else {
    writeFileSync(path.join(repoDir, '.gitignore'), `${submodulePath}/\n`)
  }
  runGitChecked(repoDir, ['add', 'lockstep.json'])
  if (!options.omitGitmodules) {
    runGitChecked(repoDir, ['add', '.gitmodules'])
  }
  if (!options.withGitlink) {
    runGitChecked(repoDir, ['add', '.gitignore'])
  }
  runGitChecked(repoDir, ['commit', '-m', 'initial fixture'])

  return {
    root,
    repoDir,
    originDir,
    submodulePath,
    submoduleDir,
    manifestPath,
    commits: { v1, v2, head, oldUnrelated },
  }
}

function writePassingVerificationReport(
  repoDir: string,
  rowId: string,
  baselineSha: string | undefined,
  candidateSha: string,
  candidateTag: string,
  verification: LockstepVerification,
): void {
  const plan = {
    version: 1 as const,
    id: rowId,
    upstream: 'pkg',
    policy: 'track-latest' as const,
    baselineSha,
    candidateSha,
    candidateTag,
    eligible: true,
    reason: 'eligible',
  }
  const context = lockstepVerificationContext(plan, verification)
  const inputHash = hashLockstepInputs(repoDir, verification, context)
  const report: LockstepVerificationReport = {
    version: 1,
    plan,
    inputHash,
    status: 'passed',
    result: {
      status: 'passed',
      features: [{ id: 'feat-1', status: 'passed', evidence: ['ok'] }],
      unmappedChanges: [],
    },
  }
  const reportPath = lockstepVerificationReportPath(repoDir, rowId)
  mkdirSync(path.dirname(reportPath), { recursive: true })
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
}

test('pure helpers: isSuspectBackward, classifyTarget, gitmodulesLabelForTag', () => {
  assert.equal(isSuspectBackward(200_000, 200_000 - 86_400), false)
  assert.equal(isSuspectBackward(200_000, 200_000 - 86_401), true)
  assert.equal(isSuspectBackward(200_000, 250_000), false)

  assert.equal(
    classifyTarget('aaa', 'aaa', () => {
      throw new Error('should not probe')
    }),
    'already-at-target',
  )
  assert.equal(
    classifyTarget('aaa', 'bbb', () => true),
    'target-behind-pin',
  )
  assert.equal(
    classifyTarget('aaa', 'bbb', () => false),
    'forward',
  )
  assert.equal(
    classifyTarget('aaa', 'bbb', () => undefined),
    'forward',
  )

  assert.equal(gitmodulesLabelForTag('deps/acorn', 'v8.14.0'), 'acorn-v8.14.0')
})

test('gitmodulesRead and gitmodulesBlockName handle present, absent, and errored config', t => {
  const fixture = createFixtureRepo(t)
  assert.equal(
    gitmodulesRead(fixture.repoDir, 'submodule.pkg.branch'),
    'v1.0.0',
  )
  assert.equal(
    gitmodulesRead(fixture.repoDir, 'submodule.pkg.missing'),
    undefined,
  )
  assert.equal(
    gitmodulesBlockName(fixture.repoDir, fixture.submodulePath),
    'pkg',
  )
  assert.equal(
    gitmodulesBlockName(fixture.repoDir, 'deps/does-not-exist'),
    undefined,
  )

  const noGitmodulesDir = mkdtempSync(path.join(os.tmpdir(), 'no-gitmodules-'))
  t.after(() => rmSync(noGitmodulesDir, { recursive: true, force: true }))
  assert.equal(gitmodulesBlockName(noGitmodulesDir, 'deps/pkg'), undefined)

  const emptyPathDir = mkdtempSync(path.join(os.tmpdir(), 'empty-path-'))
  t.after(() => rmSync(emptyPathDir, { recursive: true, force: true }))
  const origPath = process.env['PATH']
  process.env['PATH'] = emptyPathDir
  try {
    assert.equal(
      gitmodulesRead(fixture.repoDir, 'submodule.pkg.branch'),
      undefined,
    )
    assert.throws(() =>
      applyBump({
        id: 'pkg-pin',
        manifestPath: fixture.manifestPath,
        repoRoot: fixture.repoDir,
        targetTag: 'v1.1.0',
      }),
    )
  } finally {
    process.env['PATH'] = origPath
  }
})

test('writePinnedFields preserves trailing newline presence and migrates pinned_sha / pinned_tag', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'write-pinned-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const manifestWithNewline = path.join(dir, 'with-nl.json')
  writeFileSync(
    manifestWithNewline,
    `${JSON.stringify(
      {
        rows: [
          {
            kind: 'version-pin',
            id: 'a',
            upstream: 'u',
            pinned_sha: '0'.repeat(40),
            pinned_tag: 'v1.0.0',
            upgrade_policy: 'track-latest',
          },
          {
            kind: 'version-pin',
            id: 'b',
            upstream: 'u',
            pinned_tag: 'v2.0.0',
            upgrade_policy: 'track-latest',
          },
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  writePinnedFields(manifestWithNewline, 'a', { pinnedTag: 'v1.1.0' })
  const rawAfterTag = readFileSync(manifestWithNewline, 'utf8')
  assert.equal(rawAfterTag.endsWith('\n'), true)
  const parsedA = JSON.parse(rawAfterTag) as {
    rows: Array<Record<string, unknown>>
  }
  assert.equal(parsedA.rows[0]?.['pinned_sha'], undefined)
  assert.equal(parsedA.rows[0]?.['pinned_tag'], 'v1.1.0')
  assert.equal(parsedA.rows[1]?.['pinned_tag'], 'v2.0.0')

  const manifestNoNewline = path.join(dir, 'no-nl.json')
  writeFileSync(
    manifestNoNewline,
    JSON.stringify(
      {
        rows: [
          {
            kind: 'version-pin',
            id: 'a',
            upstream: 'u',
            pinned_sha: '1'.repeat(40),
            pinned_tag: 'v1.0.0',
            upgrade_policy: 'track-latest',
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  )

  writePinnedFields(manifestNoNewline, 'a', { pinnedTag: undefined })
  const rawAfterDelete = readFileSync(manifestNoNewline, 'utf8')
  assert.equal(rawAfterDelete.endsWith('\n'), false)
  const parsedDeleted = JSON.parse(rawAfterDelete) as {
    rows: Array<Record<string, unknown>>
  }
  assert.equal(parsedDeleted.rows[0]?.['pinned_sha'], undefined)
  assert.equal(parsedDeleted.rows[0]?.['pinned_tag'], undefined)
})

test('applyBump validates targetTag vs targetSha and handles skipped states', t => {
  const fixture = createFixtureRepo(t, { pinnedTag: 'v1.0.0' })

  assert.throws(
    () =>
      applyBump({
        id: 'pkg-pin',
        manifestPath: fixture.manifestPath,
        repoRoot: fixture.repoDir,
      }),
    /exactly one of targetTag \/ targetSha/,
  )
  assert.throws(
    () =>
      applyBump({
        id: 'pkg-pin',
        manifestPath: fixture.manifestPath,
        repoRoot: fixture.repoDir,
        targetTag: 'v1.1.0',
        targetSha: fixture.commits.v2,
      }),
    /exactly one of targetTag \/ targetSha/,
  )

  const noRow = applyBump({
    id: 'missing-row',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetSha: fixture.commits.v2,
  })
  assert.deepEqual(noRow, {
    committed: false,
    gitmodulesLabel: '',
    pinnedSha: '',
    state: 'skipped-no-row',
    submodulePath: undefined,
    targetTag: fixture.commits.v2.slice(0, 12),
  })

  const noSubmodule = applyBump({
    id: 'no-sub-pin',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetTag: 'v1.1.0',
  })
  assert.deepEqual(noSubmodule, {
    committed: false,
    gitmodulesLabel: '',
    pinnedSha: '',
    state: 'skipped-no-submodule',
    submodulePath: undefined,
    targetTag: 'v1.1.0',
  })

  const alreadyAtTarget = applyBump({
    id: 'pkg-pin',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetTag: 'v1.0.0',
  })
  assert.deepEqual(alreadyAtTarget, {
    committed: false,
    gitmodulesLabel: '',
    pinnedSha: fixture.commits.v1,
    state: 'skipped-already-at-target',
    submodulePath: fixture.submodulePath,
    targetTag: 'v1.0.0',
  })

  assert.throws(
    () =>
      applyBump({
        id: 'pkg-pin',
        manifestPath: fixture.manifestPath,
        repoRoot: fixture.repoDir,
        targetTag: 'v999.0.0',
      }),
    /git rev-parse v999\.0\.0\^\{commit\} failed/,
  )
})

test('applyBump detects target-behind-pin via ancestry and via committer date heuristic', t => {
  const fixture = createFixtureRepo(t, { pinnedTag: 'v1.1.0' })
  runGitChecked(fixture.submoduleDir, [
    'checkout',
    '--quiet',
    fixture.commits.v2,
  ])

  const behindByAncestry = applyBump({
    id: 'pkg-pin',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetTag: 'v1.0.0',
  })
  assert.deepEqual(behindByAncestry, {
    committed: false,
    gitmodulesLabel: '',
    pinnedSha: fixture.commits.v2,
    state: 'skipped-target-behind-pin',
    submodulePath: fixture.submodulePath,
    targetTag: 'v1.0.0',
  })

  const behindByDate = applyBump({
    id: 'pkg-pin',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetTag: 'v0.1.0-old',
  })
  assert.deepEqual(behindByDate, {
    committed: false,
    gitmodulesLabel: '',
    pinnedSha: fixture.commits.v2,
    state: 'skipped-target-behind-pin',
    submodulePath: fixture.submodulePath,
    targetTag: 'v0.1.0-old',
  })
})

test('applyBump lands a targetTag bump with gitlink, branch retarget, and hash stub args', t => {
  const fixture = createFixtureRepo(t, {
    pinnedTag: 'v1.0.0',
    withGitlink: true,
    includeBranchConfig: true,
  })
  const argsLogPath = path.join(fixture.repoDir, '.hash-stub-args.json')

  const res = applyBump({
    id: 'pkg-pin',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetTag: 'v1.1.0',
  })

  assert.deepEqual(res, {
    committed: true,
    gitmodulesLabel: 'pkg-v1.1.0',
    pinnedSha: fixture.commits.v2,
    state: 'bumped',
    submodulePath: fixture.submodulePath,
    targetTag: 'v1.1.0',
  })

  const stubArgs = JSON.parse(readFileSync(argsLogPath, 'utf8')) as string[]
  assert.deepEqual(stubArgs, [
    '--set',
    fixture.submodulePath,
    fixture.commits.v2,
    '--label',
    'pkg-v1.1.0',
    path.join(fixture.repoDir, '.gitmodules'),
  ])

  assert.equal(
    gitmodulesRead(fixture.repoDir, 'submodule.pkg.branch'),
    'v1.1.0',
  )
  const manifestAfter = JSON.parse(
    readFileSync(fixture.manifestPath, 'utf8'),
  ) as {
    rows: Array<Record<string, unknown>>
  }
  const pinRow = manifestAfter.rows.find(r => r['id'] === 'pkg-pin')
  assert.equal(pinRow?.['pinned_sha'], undefined)
  assert.equal(pinRow?.['pinned_tag'], 'v1.1.0')

  const subject = runGitChecked(fixture.repoDir, ['log', '-1', '--pretty=%s'])
  assert.equal(subject, 'chore(deps): bump pkg to v1.1.0')

  const committedGitlink = runGitChecked(fixture.repoDir, [
    'ls-tree',
    'HEAD',
    '--',
    fixture.submodulePath,
  ])
  assert.equal(committedGitlink.includes(fixture.commits.v2), true)
})

test('applyBump lands a targetSha bump without gitlink, drops pinned_tag, and formats date label', t => {
  const fixture = createFixtureRepo(t, {
    pinnedTag: 'v1.0.0',
    withGitlink: false,
    includeBranchConfig: false,
  })

  const res = applyBump({
    id: 'pkg-pin',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetSha: fixture.commits.head,
  })

  assert.deepEqual(res, {
    committed: true,
    gitmodulesLabel: 'pkg-2025.01.20',
    pinnedSha: fixture.commits.head,
    state: 'bumped',
    submodulePath: fixture.submodulePath,
    targetTag: fixture.commits.head.slice(0, 12),
  })

  const manifestAfter = JSON.parse(
    readFileSync(fixture.manifestPath, 'utf8'),
  ) as {
    rows: Array<Record<string, unknown>>
  }
  const pinRow = manifestAfter.rows.find(r => r['id'] === 'pkg-pin')
  assert.equal(pinRow?.['pinned_sha'], undefined)
  assert.equal(pinRow?.['pinned_tag'], undefined)

  const subject = runGitChecked(fixture.repoDir, ['log', '-1', '--pretty=%s'])
  assert.equal(
    subject,
    `chore(deps): bump pkg to ${fixture.commits.head.slice(0, 12)} (2025-01-20)`,
  )
})

test('applyBump skips retargetSubmoduleBranch when branch key is absent on tag bump', t => {
  const fixture = createFixtureRepo(t, {
    pinnedTag: 'v1.0.0',
    includeBranchConfig: false,
  })

  const res = applyBump({
    id: 'pkg-pin',
    manifestPath: fixture.manifestPath,
    repoRoot: fixture.repoDir,
    targetTag: 'v1.1.0',
  })

  assert.equal(res.state, 'bumped')
  assert.equal(
    gitmodulesRead(fixture.repoDir, 'submodule.pkg.branch'),
    undefined,
  )
})

test('applyBump handles merge-base unknown ancestry (status != 0/1) as forward', t => {
  const fixture = createFixtureRepo(t, { pinnedTag: 'v1.0.0' })
  const realGit = runGitChecked(fixture.repoDir, ['rev-parse', '--git-dir'])
  assert.ok(realGit.length > 0)
  const whichGit = spawnSync('which', ['git'], { encoding: 'utf8' })
  const realGitBin = whichGit.stdout.trim()
  assert.ok(existsSync(realGitBin))

  const shimBinDir = mkdtempSync(path.join(os.tmpdir(), 'git-shim-'))
  t.after(() => rmSync(shimBinDir, { recursive: true, force: true }))
  const shimGitPath = path.join(shimBinDir, 'git')
  writeFileSync(
    shimGitPath,
    `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "merge-base" ]; then
    exit 128
  fi
done
exec "${realGitBin}" "$@"
`,
    'utf8',
  )
  chmodSync(shimGitPath, 0o755)

  const origPath = process.env['PATH'] ?? ''
  process.env['PATH'] = `${shimBinDir}${path.delimiter}${origPath}`
  try {
    const res = applyBump({
      id: 'pkg-pin',
      manifestPath: fixture.manifestPath,
      repoRoot: fixture.repoDir,
      targetTag: 'v1.1.0',
    })
    assert.equal(res.state, 'bumped')
  } finally {
    process.env['PATH'] = origPath
  }
})

test('applyBump surfaces hash.mts spawn errors and non-zero exit status', t => {
  const failingFixture = createFixtureRepo(t, {
    pinnedTag: 'v1.0.0',
    failHashStub: true,
  })
  assert.throws(
    () =>
      applyBump({
        id: 'pkg-pin',
        manifestPath: failingFixture.manifestPath,
        repoRoot: failingFixture.repoDir,
        targetTag: 'v1.1.0',
      }),
    /gen\/gitmodules-hash --set failed \(status 2\): simulated hash failure/,
  )

  const spawnErrFixture = createFixtureRepo(t, { pinnedTag: 'v1.0.0' })
  const origExecPath = process.execPath
  process.execPath = path.join(spawnErrFixture.root, 'missing-node-binary')
  try {
    assert.throws(() =>
      applyBump({
        id: 'pkg-pin',
        manifestPath: spawnErrFixture.manifestPath,
        repoRoot: spawnErrFixture.repoDir,
        targetTag: 'v1.1.0',
      }),
    )
  } finally {
    process.execPath = origExecPath
  }
})

test('verifyBumpInputs checks verification reports with and without .gitmodules block', t => {
  const fixture = createFixtureRepo(t, { pinnedTag: 'v1.0.0' })
  const verification: LockstepVerification = {
    script: 'verify.mjs',
    inputs: ['input.txt'],
  }
  writeFileSync(path.join(fixture.repoDir, 'verify.mjs'), '// ok\n', 'utf8')
  writeFileSync(path.join(fixture.repoDir, 'input.txt'), 'data\n', 'utf8')

  const manifest = readManifest(fixture.manifestPath)
  verifyBumpInputs(
    fixture.repoDir,
    manifest,
    'pkg-pin',
    fixture.submodulePath,
    fixture.commits.v2,
  )

  const pinRow = manifest.rows.find(
    r => r.kind === 'version-pin' && r.id === 'pkg-pin',
  )
  assert.ok(pinRow && pinRow.kind === 'version-pin')
  pinRow.verification = verification

  assert.throws(
    () =>
      verifyBumpInputs(
        fixture.repoDir,
        manifest,
        'pkg-pin',
        fixture.submodulePath,
        fixture.commits.v2,
      ),
    /Cannot accept lockstep candidate/,
  )

  writePassingVerificationReport(
    fixture.repoDir,
    'pkg-pin',
    fixture.commits.v1,
    fixture.commits.v2,
    'v1.1.0',
    verification,
  )
  verifyBumpInputs(
    fixture.repoDir,
    manifest,
    'pkg-pin',
    fixture.submodulePath,
    fixture.commits.v2,
  )

  const noGitmodules = createFixtureRepo(t, {
    pinnedTag: 'v1.0.0',
    omitGitmodules: true,
  })
  writeFileSync(
    path.join(noGitmodules.repoDir, 'verify.mjs'),
    '// ok\n',
    'utf8',
  )
  writeFileSync(path.join(noGitmodules.repoDir, 'input.txt'), 'data\n', 'utf8')
  const manifestNoGm = readManifest(noGitmodules.manifestPath)
  const pinNoGm = manifestNoGm.rows.find(
    r => r.kind === 'version-pin' && r.id === 'pkg-pin',
  )
  assert.ok(pinNoGm && pinNoGm.kind === 'version-pin')
  pinNoGm.verification = verification
  writePassingVerificationReport(
    noGitmodules.repoDir,
    'pkg-pin',
    undefined,
    noGitmodules.commits.v2,
    'v1.1.0',
    verification,
  )
  verifyBumpInputs(
    noGitmodules.repoDir,
    manifestNoGm,
    'pkg-pin',
    noGitmodules.submodulePath,
    noGitmodules.commits.v2,
  )
})
