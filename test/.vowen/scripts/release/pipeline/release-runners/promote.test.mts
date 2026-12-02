import assert from 'node:assert/strict'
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
import test from 'node:test'

import { hashBuffer } from '../../../../../../.vowen/scripts/lib/verify-release-hashes.mts'
import {
  logger,
  NON_INTERACTIVE_RENDER_ENV,
  PTY_FILE_STDOUT_MESSAGE,
} from '../../../../../../.vowen/scripts/registry/shared.mts'
import {
  NO_TTY_APPROVE_DETAIL,
  publishedReleaseDigestMatches,
  runApproveStep,
  runReleaseStage,
} from '../../../../../../.vowen/scripts/release/pipeline/release-runners/promote.mts'
import type { StageReceipt } from '../../../../../../.vowen/scripts/release/pipeline/state.mts'

const VALID_SHA = 'a'.repeat(40)

function makeTempPkg(
  t: test.TestContext,
  pkg = { name: '@vowen/sample', version: '1.2.3' },
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-promote-test-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg))
  return dir
}

function makeTarball(
  t: test.TestContext,
  contents = 'tarball-bytes-v1.2.3',
): {
  checksums: {
    sha1: string
    sha512: string
    tarballName: string
    version: string
  }
  tarballPath: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-promote-tar-'))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  const tarballPath = path.join(dir, 'vowen-sample-1.2.3.tgz')
  const buf = Buffer.from(contents, 'utf8')
  writeFileSync(tarballPath, buf)
  const digest = hashBuffer(buf)
  return {
    checksums: {
      sha1: digest.shasum,
      sha512: digest.integrity.slice('sha512-'.length),
      tarballName: 'vowen-sample-1.2.3.tgz',
      version: '1.2.3',
    },
    tarballPath,
  }
}

function passingApproveReceipt(version = '1.2.3'): StageReceipt {
  return {
    at: '2026-01-01T00:00:00.000Z',
    detail: 'approved',
    dryRun: false,
    key: version,
    status: 'passed',
  }
}

test('publishedReleaseDigestMatches requires both sha1 and sha512-prefixed integrity', () => {
  const expected = {
    sha1: 'deadbeef',
    sha512: 'abc123==',
    tarballName: 'sample-1.0.0.tgz',
    version: '1.0.0',
  }
  assert.equal(
    publishedReleaseDigestMatches(expected, {
      integrity: 'sha512-abc123==',
      shasum: 'deadbeef',
    }),
    true,
  )
  assert.equal(
    publishedReleaseDigestMatches(expected, {
      integrity: 'sha512-abc123==',
      shasum: 'wrong',
    }),
    false,
  )
  assert.equal(
    publishedReleaseDigestMatches(expected, {
      integrity: 'sha512-wrong==',
      shasum: 'deadbeef',
    }),
    false,
  )
})

test('runApproveStep refuses non-TTY non-dry-run without --yes', async t => {
  const cwd = makeTempPkg(t)
  const outcome = await runApproveStep({
    cwd,
    deps: { isTty: false },
    dryRun: false,
  })
  assert.deepEqual(outcome, {
    detail: NO_TTY_APPROVE_DETAIL,
    status: 'failed',
  })
})

test('runApproveStep covers TTY, non-TTY PTY (darwin/linux/win32), pumped PTY, flags, and exit codes', async t => {
  const cwd = makeTempPkg(t)

  // 1. Interactive TTY with --yes, --otp, --source-binding, verifyLocalVersion=false
  const inheritCalls: Array<{
    args: string[]
    cmd: string
    cwd: string
    env: NodeJS.ProcessEnv | undefined
  }> = []
  const ttyPass = await runApproveStep({
    cwd,
    deps: {
      runInherit: async (cmd, args, dir, env) => {
        inheritCalls.push({ args, cmd, cwd: dir, env })
        return 0
      },
    },
    dryRun: false,
    isTty: true,
    otp: '123456',
    sourceBinding: { publishRunId: 9876, sourceSha: VALID_SHA },
    verifyLocalVersion: false,
    yes: true,
  })
  assert.deepEqual(ttyPass, {
    detail:
      'npm approval completed; each selected package was verified by the approval runner.',
    status: 'passed',
  })
  assert.deepEqual(inheritCalls, [
    {
      args: [
        '.vowen/scripts/npm/publish/run-cli.mts',
        '--approve',
        '--yes',
        '--otp',
        '123456',
        '--source-sha',
        VALID_SHA,
        '--publish-run-id',
        '9876',
      ],
      cmd: 'node',
      cwd,
      env: undefined,
    },
  ])

  // 2. Dry-run skips PTY and passes on exit 0
  inheritCalls.length = 0
  const dryOutcome = await runApproveStep({
    cwd,
    deps: {
      runInherit: async (cmd, args, dir, env) => {
        inheritCalls.push({ args, cmd, cwd: dir, env })
        return 0
      },
    },
    dryRun: true,
    isTty: false,
  })
  assert.deepEqual(dryOutcome, {
    detail: '[dry-run] approve preview (no promote)',
    status: 'passed',
  })
  assert.deepEqual(inheritCalls[0]?.args, [
    '.vowen/scripts/npm/publish/run-cli.mts',
    '--approve',
    '--dry-run',
  ])

  // 3. Non-zero exit code fails loudly
  const nonzero = await runApproveStep({
    cwd,
    deps: {
      runInherit: async () => 3,
    },
    dryRun: false,
    isTty: true,
  })
  assert.equal(nonzero.status, 'failed')
  assert.match(nonzero.detail, /npm-publish\.mts --approve exited 3\./)

  // 4. Non-TTY + --yes on darwin without file-backed stdout uses runInherit with script(1)
  inheritCalls.length = 0
  const darwinPty = await runApproveStep({
    cwd,
    deps: {
      registryLive: async () => true,
      runInherit: async (cmd, args, dir, env) => {
        inheritCalls.push({ args, cmd, cwd: dir, env })
        return 0
      },
    },
    dryRun: false,
    isTty: false,
    platform: 'darwin',
    stdoutIsFile: false,
    yes: true,
  })
  assert.deepEqual(darwinPty, {
    detail: 'staged package approved — public on npm',
    status: 'passed',
  })
  assert.equal(inheritCalls[0]?.cmd, 'script')
  assert.deepEqual(inheritCalls[0]?.args.slice(0, 3), [
    '-q',
    '/dev/null',
    'node',
  ])
  assert.deepEqual(inheritCalls[0]?.env, NON_INTERACTIVE_RENDER_ENV)

  // 5. Non-TTY + --yes on linux with stdoutIsFile=true pumps PTY and logs notice
  const pumpedCalls: Array<{
    cwd: string
    env: NodeJS.ProcessEnv | undefined
    pty: { args: readonly string[]; command: string }
  }> = []
  const logs: string[] = []
  const logMock = t.mock.method(logger, 'log', (msg: string) => {
    logs.push(msg)
  })
  try {
    const linuxPumped = await runApproveStep({
      cwd,
      deps: {
        registryLive: async () => false,
        runPtyPumped: async (pty, dir, env) => {
          pumpedCalls.push({ cwd: dir, env, pty })
          return 0
        },
      },
      dryRun: false,
      isTty: false,
      platform: 'linux',
      stdoutIsFile: true,
      yes: true,
    })
    assert.equal(linuxPumped.status, 'failed')
    assert.match(
      linuxPumped.detail,
      /approve exited 0 but @vowen\/sample@1\.2\.3 is NOT on the registry/,
    )
    assert.equal(pumpedCalls.length, 1)
    assert.equal(pumpedCalls[0]?.pty.command, 'script')
    assert.equal(pumpedCalls[0]?.pty.args[0], '-qec')
    assert.deepEqual(pumpedCalls[0]?.env, NON_INTERACTIVE_RENDER_ENV)
    assert.equal(logs.includes(`[pty] ${PTY_FILE_STDOUT_MESSAGE}`), true)
  } finally {
    logMock.mock.restore()
  }

  // 6. Non-TTY + --yes on win32 has no PTY wrapper and falls back to plain node
  inheritCalls.length = 0
  const win32Approve = await runApproveStep({
    cwd,
    deps: {
      registryLive: async () => true,
      runInherit: async (cmd, args, dir, env) => {
        inheritCalls.push({ args, cmd, cwd: dir, env })
        return 0
      },
    },
    dryRun: false,
    isTty: false,
    platform: 'win32',
    yes: true,
  })
  assert.equal(win32Approve.status, 'passed')
  assert.equal(inheritCalls[0]?.cmd, 'node')

  // 7. Omitted platform and omitted stdoutIsFile exercise default platform + stdoutIsFileBacked()
  const defaultPlatformApprove = await runApproveStep({
    cwd,
    deps: {
      registryLive: async () => true,
      runInherit: async () => 0,
      runPtyPumped: async () => 0,
    },
    dryRun: false,
    isTty: false,
    yes: true,
  })
  assert.equal(defaultPlatformApprove.status, 'passed')
})

test('runReleaseStage handles GitHub config resolution, dry-run, and input validation', async t => {
  // 1. Disabled via vowen.json when githubReleaseEnabled option is omitted
  const disabledDir = makeTempPkg(t)
  mkdirSync(path.join(disabledDir, '.config', 'repo'), { recursive: true })
  writeFileSync(
    path.join(disabledDir, '.config', 'repo', 'vowen.json'),
    JSON.stringify({ release: { github: false } }),
  )
  assert.deepEqual(
    await runReleaseStage({
      approveReceipt: undefined,
      cwd: disabledDir,
      dryRun: false,
      targetVersion: '1.2.3',
    }),
    {
      detail: 'GitHub releases are disabled for this repository.',
      status: 'passed',
    },
  )

  // 2. Enabled by default when no vowen.json exists + dryRun returns deferred
  const cwd = makeTempPkg(t)
  assert.deepEqual(
    await runReleaseStage({
      approveReceipt: undefined,
      cwd,
      dryRun: true,
      targetVersion: '1.2.3',
    }),
    {
      detail:
        '[dry-run] would verify the reserved v1.2.3 tag and GitHub release.',
      status: 'deferred',
    },
  )

  // 3. Missing checksums / mismatched checksum version / missing or non-passed approveReceipt
  const { checksums } = makeTarball(t)
  const badInputs: Array<{
    approveReceipt: StageReceipt | undefined
    releaseChecksums: typeof checksums | undefined
    stagedSha: string | undefined
    pattern: RegExp
  }> = [
    {
      approveReceipt: passingApproveReceipt(),
      pattern: /requires a passing approval and staged-byte digest/,
      releaseChecksums: undefined,
      stagedSha: VALID_SHA,
    },
    {
      approveReceipt: passingApproveReceipt(),
      pattern: /requires a passing approval and staged-byte digest/,
      releaseChecksums: { ...checksums, version: '9.9.9' },
      stagedSha: VALID_SHA,
    },
    {
      approveReceipt: undefined,
      pattern: /requires a passing approval and staged-byte digest/,
      releaseChecksums: checksums,
      stagedSha: VALID_SHA,
    },
    {
      approveReceipt: { ...passingApproveReceipt(), status: 'failed' },
      pattern: /requires a passing approval and staged-byte digest/,
      releaseChecksums: checksums,
      stagedSha: VALID_SHA,
    },
    {
      approveReceipt: passingApproveReceipt(),
      pattern: /staged source commit is missing or malformed/,
      releaseChecksums: checksums,
      stagedSha: undefined,
    },
    {
      approveReceipt: passingApproveReceipt(),
      pattern: /staged source commit is missing or malformed/,
      releaseChecksums: checksums,
      stagedSha: 'not-a-40-char-sha',
    },
  ]

  for (const item of badInputs) {
    const outcome = await runReleaseStage({
      approveReceipt: item.approveReceipt,
      cwd,
      dryRun: false,
      githubReleaseEnabled: true,
      releaseChecksums: item.releaseChecksums,
      stagedSha: item.stagedSha,
      targetVersion: '1.2.3',
    })
    assert.equal(outcome.status, 'failed')
    assert.match(outcome.detail, item.pattern)
  }
})

test('runReleaseStage handles registry liveness retries, dist/tarball/digest failures, tag/release failures, and marker read-back', async t => {
  const cwd = makeTempPkg(t)
  const { checksums, tarballPath } = makeTarball(t)

  // 1. Registry never becomes live after 6 attempts (5 sleeps)
  const sleepCalls: number[] = []
  const notLive = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      registryLive: async () => false,
      sleep: async ms => {
        sleepCalls.push(ms)
      },
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(notLive.status, 'failed')
  assert.match(
    notLive.detail,
    /has not made @vowen\/sample@1\.2\.3 publicly available yet/,
  )
  assert.deepEqual(sleepCalls, [5000, 5000, 5000, 5000, 5000])

  // 2. Registry dist missing or shasum mismatch
  const badDist = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      fetchRegistryDist: async () => ({}),
      registryLive: async () => true,
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(badDist.status, 'failed')
  assert.match(badDist.detail, /does not expose the exact staged SHA-1/)

  const mismatchDist = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: '0'.repeat(40) },
      }),
      registryLive: async () => true,
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(mismatchDist.status, 'failed')
  assert.match(mismatchDist.detail, /does not expose the exact staged SHA-1/)

  // 3. Tarball download missing or non-existent path
  const missingTarball = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      downloadRegistryTarball: async () => undefined,
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: checksums.sha1 },
      }),
      registryLive: async () => true,
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(missingTarball.status, 'failed')
  assert.match(missingTarball.detail, /Published tarball unavailable/)

  const nonexistentTarball = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      downloadRegistryTarball: async () => path.join(cwd, 'does-not-exist.tgz'),
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: checksums.sha1 },
      }),
      registryLive: async () => true,
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(nonexistentTarball.status, 'failed')
  assert.match(nonexistentTarball.detail, /Published tarball unavailable/)

  // 4. Published tarball bytes differ from expected checksums
  const { tarballPath: wrongTarballPath } = makeTarball(t, 'different-bytes')
  const digestMismatch = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      downloadRegistryTarball: async () => wrongTarballPath,
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: checksums.sha1 },
      }),
      registryLive: async () => true,
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(digestMismatch.status, 'failed')
  assert.match(
    digestMismatch.detail,
    /Published npm bytes differ from the verified stage/,
  )

  // 5. Reserved tag verification fails
  const tagFail = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      downloadRegistryTarball: async () => tarballPath,
      ensureTag: async () => false,
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: checksums.sha1 },
      }),
      registryLive: async () => true,
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(tagFail.status, 'failed')
  assert.match(
    tagFail.detail,
    /Reserved tag v1\.2\.3 does not resolve to staged source/,
  )

  // 6. ensureRelease returns false -> finalization failed
  const releaseFail = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      downloadRegistryTarball: async () => tarballPath,
      ensureRelease: async () => false,
      ensureTag: async () => true,
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: checksums.sha1 },
      }),
      registryLive: async () => true,
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(releaseFail.status, 'failed')
  assert.match(releaseFail.detail, /GitHub release finalization failed/)

  // 7. Registry succeeds on retry, ensureRelease packs assets and cleans temp dir, markers incomplete
  let liveAttempts = 0
  let capturedChecksumText = ''
  let capturedAssetDir = ''
  const markersFail = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      downloadRegistryTarball: async () => tarballPath,
      ensureRelease: async (_pkg, options) => {
        const assets = (await options?.packAssets?.()) ?? []
        assert.equal(assets.length, 2)
        assert.equal(assets[0], tarballPath)
        capturedAssetDir = path.dirname(assets[1]!)
        capturedChecksumText = readFileSync(assets[1]!, 'utf8')
        return true
      },
      ensureTag: async () => true,
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: checksums.sha1 },
      }),
      registryLive: async () => {
        liveAttempts += 1
        return liveAttempts >= 2
      },
      runCapture: async cmd => {
        if (cmd === 'git') {
          return { code: 0, stdout: 'sha\trefs/tags/v1.2.3\n' }
        }
        return {
          code: 0,
          stdout: JSON.stringify({ isDraft: true, tagName: 'v1.2.3' }),
        }
      },
      sleep: async () => {},
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.equal(markersFail.status, 'failed')
  assert.match(markersFail.detail, /Release reservation is incomplete\./)
  assert.match(markersFail.detail, /still a DRAFT/)
  assert.equal(
    capturedChecksumText,
    `sha1: ${checksums.sha1}  ${checksums.tarballName}\nsha512-base64: ${checksums.sha512}  ${checksums.tarballName}\n`,
  )
  assert.equal(existsSync(capturedAssetDir), false)

  // 8. Full success with probeReleaseMarkers returning ok=true
  const passed = await runReleaseStage({
    approveReceipt: passingApproveReceipt(),
    cwd,
    deps: {
      downloadRegistryTarball: async () => tarballPath,
      ensureRelease: async () => true,
      ensureTag: async () => true,
      fetchRegistryDist: async () => ({
        '1.2.3': { shasum: checksums.sha1 },
      }),
      registryLive: async () => true,
      runCapture: async cmd => {
        if (cmd === 'git') {
          return { code: 0, stdout: 'sha\trefs/tags/v1.2.3\n' }
        }
        return {
          code: 0,
          stdout: JSON.stringify({ isDraft: false, tagName: 'v1.2.3' }),
        }
      },
    },
    dryRun: false,
    githubReleaseEnabled: true,
    releaseChecksums: checksums,
    stagedSha: VALID_SHA,
    targetVersion: '1.2.3',
  })
  assert.deepEqual(passed, {
    detail:
      'tag v1.2.3 on origin + published GitHub release confirmed by read-back',
    status: 'passed',
  })
})
