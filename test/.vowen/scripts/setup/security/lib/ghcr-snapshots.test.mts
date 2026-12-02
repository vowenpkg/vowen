import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  clearGhcrTokenCache,
  isValidSha256Hex,
  readSnapshotsManifest,
  requestAnonymousGhcrToken,
  restoreSnapshotArchive,
  selectSnapshotTarget,
  type SnapshotsManifest,
} from '../../../../../../.vowen/scripts/setup/security/lib/ghcr-snapshots.mts'

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ghcr-snap-test-'))
  t.after(() => {
    clearGhcrTokenCache()
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

const VALID_HEX = sha('payload')

const SAMPLE_MANIFEST: SnapshotsManifest = {
  repository: 'vowenpkg/vowen/security-tools',
  tools: {
    agentshield: {
      baseVersion: '1.6.0',
      integrity: 'sha512-abc',
      platforms: {
        universal: { archive: 'agentshield-1.6.0.tar.gz', sha256: VALID_HEX },
      },
    },
    zizmor: {
      baseVersion: '1.33.1',
      commit: '9c2ceb0e1fc21e88603e3af80f1e881e6d5b34bb',
      platforms: {
        'linux-x64': { archive: 'zizmor-linux-x64.tar.gz', sha256: VALID_HEX },
        'win32-x64': { archive: 'zizmor-win32-x64.zip', sha256: VALID_HEX },
      },
    },
  },
}

test('isValidSha256Hex and readSnapshotsManifest validate inputs', t => {
  assert.equal(isValidSha256Hex(VALID_HEX), true)
  assert.equal(isValidSha256Hex('not-hex'), false)
  const dir = makeTempDir(t)
  assert.equal(readSnapshotsManifest(path.join(dir, 'missing.json')), undefined)
  const badPath = path.join(dir, 'bad.json')
  writeFileSync(badPath, '{invalid')
  assert.equal(readSnapshotsManifest(badPath), undefined)
  const wrongShapePath = path.join(dir, 'wrong-shape.json')
  writeFileSync(
    wrongShapePath,
    JSON.stringify({ repository: 'r', tools: null }),
  )
  assert.equal(readSnapshotsManifest(wrongShapePath), undefined)
  const nullPath = path.join(dir, 'null.json')
  writeFileSync(nullPath, 'null')
  assert.equal(readSnapshotsManifest(nullPath), undefined)
  const okPath = path.join(dir, 'ok.json')
  writeFileSync(okPath, JSON.stringify(SAMPLE_MANIFEST))
  assert.equal(
    readSnapshotsManifest(okPath)?.repository,
    'vowenpkg/vowen/security-tools',
  )
})

test('selectSnapshotTarget enforces version retirement, lock/patch/integrity, and platform fallbacks', t => {
  const dir = makeTempDir(t)
  const retired = selectSnapshotTarget({
    expectedVersion: '1.34.0',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok('disabledReason' in retired)

  const winArm = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'win32-arm64',
    tool: 'zizmor',
  })
  assert.ok('archive' in winArm && winArm.archive === 'zizmor-win32-x64.zip')

  const universal = selectSnapshotTarget({
    expectedIntegrity: 'sha512-abc',
    expectedVersion: '1.6.0',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'darwin-arm64',
    tool: 'agentshield',
  })
  assert.ok(
    'archive' in universal && universal.archive === 'agentshield-1.6.0.tar.gz',
  )

  const lockFile = path.join(dir, 'uv.lock')
  writeFileSync(lockFile, 'lock-v1')
  const missingLock = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    lockFilePath: path.join(dir, 'nope.lock'),
    manifest: {
      repository: 'vowenpkg/vowen/security-tools',
      tools: {
        zizmor: {
          ...SAMPLE_MANIFEST.tools.zizmor!,
          lockSha256: sha('lock-v1'),
        },
      },
    },
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok(
    'disabledReason' in missingLock &&
      missingLock.disabledReason.includes('missing lockfile'),
  )

  const invalidHexLock = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    lockFilePath: lockFile,
    manifest: {
      repository: 'vowenpkg/vowen/security-tools',
      tools: {
        zizmor: {
          ...SAMPLE_MANIFEST.tools.zizmor!,
          lockSha256: 'not-a-sha',
        },
      },
    },
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok(
    'disabledReason' in invalidHexLock &&
      invalidHexLock.disabledReason.includes('lockfile digest changed'),
  )

  const lockMismatch = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    lockFilePath: lockFile,
    manifest: {
      repository: 'vowenpkg/vowen/security-tools',
      tools: {
        zizmor: {
          ...SAMPLE_MANIFEST.tools.zizmor!,
          lockSha256: sha('other'),
        },
      },
    },
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok('disabledReason' in lockMismatch)

  const emptyRepo = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    manifest: { repository: '', tools: {} },
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok(
    'disabledReason' in emptyRepo &&
      emptyRepo.disabledReason === 'snapshots manifest unavailable',
  )

  const undeclaredTool = selectSnapshotTarget({
    expectedVersion: '2.7.1',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'jactionlint',
  })
  assert.ok(
    'disabledReason' in undeclaredTool &&
      undeclaredTool.disabledReason ===
        'jactionlint not declared in snapshots.json',
  )

  const patchFile = path.join(dir, 'backport.patch')
  writeFileSync(patchFile, 'patch-v1')
  const missingPatch = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    manifest: {
      repository: 'vowenpkg/vowen/security-tools',
      tools: {
        zizmor: {
          ...SAMPLE_MANIFEST.tools.zizmor!,
          patchSha256: sha('patch-v1'),
        },
      },
    },
    patchFilePath: path.join(dir, 'missing.patch'),
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok(
    'disabledReason' in missingPatch &&
      missingPatch.disabledReason.includes('missing patch'),
  )

  const patchMismatch = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    manifest: {
      repository: 'vowenpkg/vowen/security-tools',
      tools: {
        zizmor: {
          ...SAMPLE_MANIFEST.tools.zizmor!,
          patchSha256: sha('patch-other'),
        },
      },
    },
    patchFilePath: patchFile,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok(
    'disabledReason' in patchMismatch &&
      patchMismatch.disabledReason === 'zizmor patch digest changed',
  )

  const patchMatch = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    manifest: {
      repository: 'vowenpkg/vowen/security-tools',
      tools: {
        zizmor: {
          ...SAMPLE_MANIFEST.tools.zizmor!,
          patchSha256: sha('patch-v1'),
        },
      },
    },
    patchFilePath: patchFile,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok('archive' in patchMatch)

  const integrityMismatch = selectSnapshotTarget({
    expectedIntegrity: 'sha512-different',
    expectedVersion: '1.6.0',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'darwin-arm64',
    tool: 'agentshield',
  })
  assert.ok(
    'disabledReason' in integrityMismatch &&
      integrityMismatch.disabledReason === 'agentshield integrity changed',
  )

  const unsupportedPlatform = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'freebsd-x64',
    tool: 'zizmor',
  })
  assert.ok(
    'disabledReason' in unsupportedPlatform &&
      unsupportedPlatform.disabledReason ===
        'no snapshot for zizmor on freebsd-x64',
  )

  const unpublishedDigest = selectSnapshotTarget({
    expectedVersion: '1.33.1',
    manifest: {
      repository: 'vowenpkg/vowen/security-tools',
      tools: {
        zizmor: {
          ...SAMPLE_MANIFEST.tools.zizmor!,
          platforms: {
            'linux-x64': {
              archive: 'zizmor-linux-x64.tar.gz',
              sha256: 'pending',
            },
          },
        },
      },
    },
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.ok(
    'disabledReason' in unpublishedDigest &&
      unpublishedDigest.disabledReason === 'snapshot digest not published yet',
  )
})

test('requestAnonymousGhcrToken memoizes one token per repository and evicts failures', async t => {
  makeTempDir(t)
  let calls = 0
  const fetchMock: typeof fetch = async () => {
    calls += 1
    return new Response(JSON.stringify({ token: 'tok-1' }), { status: 200 })
  }
  const [a, b] = await Promise.all([
    requestAnonymousGhcrToken('vowenpkg/vowen/security-tools', fetchMock),
    requestAnonymousGhcrToken('vowenpkg/vowen/security-tools', fetchMock),
  ])
  assert.equal(a, 'tok-1')
  assert.equal(b, 'tok-1')
  assert.equal(calls, 1)

  // Non-OK status returns undefined and does not remain cached.
  assert.equal(
    await requestAnonymousGhcrToken('vowenpkg/vowen/fail-http', async () => {
      return new Response('', { status: 503 })
    }),
    undefined,
  )
  // Network error returns undefined and does not remain cached.
  assert.equal(
    await requestAnonymousGhcrToken('vowenpkg/vowen/fail-http', async () => {
      throw new Error('dns failure')
    }),
    undefined,
  )
  // Subsequent retry succeeds with access_token fallback.
  assert.equal(
    await requestAnonymousGhcrToken('vowenpkg/vowen/fail-http', async () => {
      return new Response(JSON.stringify({ access_token: 'tok-2' }), {
        status: 200,
      })
    }),
    'tok-2',
  )
})

test('restoreSnapshotArchive handles download, cache hit, unavailable, and corrupt states', async t => {
  const dir = makeTempDir(t)
  const cacheDir = path.join(dir, 'cache')

  const unavailable = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    fetchImpl: async url => {
      if (String(url).includes('/token')) {
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 })
      }
      return new Response('', { status: 404 })
    },
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(unavailable.state, 'unavailable')

  const corruptDownload = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    fetchImpl: async url => {
      if (String(url).includes('/token')) {
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 })
      }
      return new Response('corrupt-bytes', { status: 200 })
    },
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(corruptDownload.state, 'corrupt')

  const restored = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    fetchImpl: async url => {
      if (String(url).includes('/token')) {
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 })
      }
      return new Response('payload', { status: 200 })
    },
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(restored.state, 'restored')
  assert.equal(restored.cached, false)
  assert.ok(existsSync(restored.archivePath))

  const cached = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(cached.state, 'restored')
  assert.equal(cached.cached, true)

  writeFileSync(restored.archivePath, 'tampered')
  const corruptCache = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(corruptCache.state, 'corrupt')
  assert.equal(existsSync(restored.archivePath), false)

  // Disabled when target version is retired.
  const disabled = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '9.9.9',
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(disabled.state, 'disabled')

  // Unavailable when anonymous GHCR token cannot be acquired.
  clearGhcrTokenCache()
  const noToken = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    fetchImpl: async () => new Response('', { status: 401 }),
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(noToken.state, 'unavailable')
  assert.equal(noToken.reason, 'GHCR anonymous pull token unavailable')

  // Unavailable when blob fetch throws an Error or non-Error.
  clearGhcrTokenCache()
  const fetchThrows = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    fetchImpl: async url => {
      if (String(url).includes('/token')) {
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 })
      }
      throw new Error('socket hang up')
    },
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(fetchThrows.state, 'unavailable')
  assert.equal(fetchThrows.reason, 'socket hang up')

  const fetchThrowsRaw = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    fetchImpl: async url => {
      if (String(url).includes('/token')) {
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 })
      }
      throw 'raw network fail'
    },
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(fetchThrowsRaw.state, 'unavailable')
  assert.equal(fetchThrowsRaw.reason, 'raw network fail')

  // Unavailable on unexpected non-ok HTTP status (not in UNAVAILABLE_STATUSES and < 500).
  const unexpectedHttp = await restoreSnapshotArchive({
    cacheDir,
    expectedVersion: '1.33.1',
    fetchImpl: async url => {
      if (String(url).includes('/token')) {
        return new Response(JSON.stringify({ token: 'tok' }), { status: 200 })
      }
      return new Response('', { status: 418 })
    },
    manifest: SAMPLE_MANIFEST,
    platformKey: 'linux-x64',
    tool: 'zizmor',
  })
  assert.equal(unexpectedHttp.state, 'unavailable')
  assert.equal(unexpectedHttp.reason, 'Unexpected GHCR response HTTP 418')
})
