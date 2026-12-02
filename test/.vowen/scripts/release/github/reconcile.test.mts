import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface LogCall {
  level: 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface RunCaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface ReconcileMockState {
  logs: LogCall[]
  runCaptureCalls: RunCaptureCall[]
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  setRootPath: (nextRoot: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.releaseGithubReconcileMocks')

const mockState: ReconcileMockState = {
  logs: [],
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stdout: '' }),
  setRootPath: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-reconcile-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseGithubReconcileMocks')]
          export let rootPath = ''
          state.setRootPath = nextRoot => {
            rootPath = nextRoot
          }
          export const logger = {
            fail: message => state.logs.push({ level: 'fail', message }),
            log: message => state.logs.push({ level: 'log', message }),
            success: message => state.logs.push({ level: 'success', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
          }
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return await state.runCaptureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../../registry/shared.mts' &&
      context.parentURL?.endsWith(
        '/.vowen/scripts/release/github/reconcile.mts',
      )
    ) {
      return { shortCircuit: true, url: 'mock:release-reconcile-shared' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  extractChangelogSection,
  githubReleaseChannelArgs,
  parseReleaseAssets,
  reconcileGithubRelease,
  releaseIsDraft,
  releaseIsPublished,
} = await import('../../../../../.vowen/scripts/release/github/reconcile.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const COMMIT_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const TAG_SHA = '1111111111111111111111111111111111111111'

function setupContext(
  t: test.TestContext,
  options: {
    changelog?: string | undefined
    env?: Record<string, string | undefined> | undefined
    packageName?: string | undefined
    version?: string | undefined
  } = {},
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reconcile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const version = options.version ?? '1.2.3'
  const notesFile = path.join(os.tmpdir(), `release-notes-${version}.md`)
  t.after(() => rmSync(notesFile, { force: true }))

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: options.packageName ?? '@acme/widget',
      version,
    }),
  )
  if (options.changelog !== undefined) {
    writeFileSync(path.join(dir, 'CHANGELOG.md'), options.changelog)
  }

  const prevExitCode = process.exitCode
  const envKeys = [
    'GITHUB_REPOSITORY',
    'RELEASE_REVISION',
    'GITHUB_SHA',
  ] as const
  const prevEnv = new Map<string, string | undefined>(
    envKeys.map(key => [key, process.env[key]]),
  )

  process.exitCode = undefined
  for (const key of envKeys) {
    delete process.env[key]
  }
  if (options.env) {
    for (const [key, value] of Object.entries(options.env)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }

  t.after(() => {
    process.exitCode = prevExitCode
    for (const [key, value] of prevEnv.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  mockState.logs.length = 0
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '' })
  mockState.setRootPath(dir)
  return dir
}

function sha256Hex(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

test('extractChangelogSection handles missing file, missing heading, fenced headings, link headings, EOF, and empty body', t => {
  const dir = setupContext(t)
  assert.equal(
    extractChangelogSection('1.2.3', { root: dir }),
    'Release 1.2.3.',
  )

  writeFileSync(
    path.join(dir, 'CHANGELOG.md'),
    [
      '# Changelog',
      '',
      '## [v2.0.0](https://example.com/v2.0.0) - 2026-02-01',
      '',
      '```markdown',
      '## 1.0.0 fake heading inside fence',
      '```',
      '',
      'Added feature.',
      '',
      '## 1.2.3',
      '',
      '## 1.0.0',
      '',
      'Initial release.',
    ].join('\n'),
  )

  assert.equal(extractChangelogSection('9.9.9'), 'Release 9.9.9.')
  assert.equal(
    extractChangelogSection('2.0.0'),
    '```markdown\n## 1.0.0 fake heading inside fence\n```\n\nAdded feature.',
  )
  assert.equal(extractChangelogSection('1.2.3'), 'Release 1.2.3.')
  assert.equal(extractChangelogSection('1.0.0'), 'Initial release.')
})

test('releaseIsDraft and releaseIsPublished parse gh json outputs safely', () => {
  assert.equal(releaseIsDraft('{"isDraft":true}'), true)
  assert.equal(releaseIsDraft('{"isDraft":false}'), false)
  assert.equal(releaseIsDraft('null'), false)
  assert.equal(releaseIsDraft('{bad-json'), false)

  assert.equal(
    releaseIsPublished('{"isDraft":false,"tagName":"v1.2.3"}', 'v1.2.3'),
    true,
  )
  assert.equal(
    releaseIsPublished('{"isDraft":true,"tagName":"v1.2.3"}', 'v1.2.3'),
    false,
  )
  assert.equal(
    releaseIsPublished('{"isDraft":false,"tagName":"v9.9.9"}', 'v1.2.3'),
    false,
  )
  assert.equal(releaseIsPublished('null', 'v1.2.3'), false)
  assert.equal(releaseIsPublished('{bad-json', 'v1.2.3'), false)
})

test('parseReleaseAssets validates assets array and optional metadata fields', () => {
  assert.equal(parseReleaseAssets('{bad-json'), undefined)
  assert.equal(parseReleaseAssets('{"assets":"nope"}'), undefined)
  assert.equal(parseReleaseAssets('{"assets":[null]}'), undefined)
  assert.equal(parseReleaseAssets('{"assets":[{"name":""}]}'), undefined)
  assert.equal(parseReleaseAssets('{"assets":[{"name":123}]}'), undefined)

  assert.deepEqual(
    parseReleaseAssets(
      JSON.stringify({
        assets: [
          { name: 'pkg.tgz', digest: 'sha256:abc', size: 128 },
          { name: 'checksums.txt', digest: 42, size: 1.5 },
        ],
      }),
    ),
    [
      { name: 'pkg.tgz', digest: 'sha256:abc', size: 128 },
      { name: 'checksums.txt' },
    ],
  )
})

test('githubReleaseChannelArgs returns prerelease flags only for prerelease tags', () => {
  assert.deepEqual(githubReleaseChannelArgs('v1.2.3-alpha.1'), [
    '--prerelease',
    '--latest=false',
  ])
  assert.deepEqual(githubReleaseChannelArgs('1.2.3-rc.1+build.9'), [
    '--prerelease',
    '--latest=false',
  ])
  assert.deepEqual(githubReleaseChannelArgs('v1.2.3'), [])
  assert.deepEqual(githubReleaseChannelArgs('1.2.3+build.9'), [])
})

test('reconcileGithubRelease validates repository and source SHA identity', async t => {
  setupContext(t, { env: {} })
  mockState.runCaptureHandler = async () => ({ code: 0, stdout: 'not-a-sha\n' })
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /GitHub release identity is incomplete/u,
  )

  setupContext(t, {
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
      RELEASE_REVISION: 'invalid-sha',
    },
  })
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /GitHub release identity is incomplete/u,
  )
})

test('reconcileGithubRelease resolves tag objects and detects tag identity mismatches', async t => {
  setupContext(t, {
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
      GITHUB_SHA: COMMIT_SHA,
    },
  })

  mockState.runCaptureHandler = async () => ({ code: 1, stdout: '' })
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /Could not resolve GitHub tag v1\.2\.3 to a commit\./u,
  )

  mockState.runCaptureHandler = async () => ({ code: 0, stdout: '{bad' })
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /GitHub returned malformed tag data for v1\.2\.3\./u,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({ object: { sha: 'bad', type: 'commit' } }),
  })
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /GitHub returned an invalid tag object for v1\.2\.3\./u,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({ object: { sha: COMMIT_SHA, type: 'tree' } }),
  })
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /GitHub tag v1\.2\.3 does not resolve to a commit\./u,
  )

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({ object: { sha: TAG_SHA, type: 'tag' } }),
  })
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /GitHub tag v1\.2\.3 has too many nested tag objects\./u,
  )

  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'gh') {
      return {
        code: 0,
        stdout: JSON.stringify({ object: { sha: COMMIT_SHA, type: 'commit' } }),
      }
    }
    return { code: 1, stdout: '' }
  }
  await assert.rejects(
    () =>
      reconcileGithubRelease({
        packageName: '@acme/widget',
        version: '1.2.3',
        packAssets: async () => [],
      }),
    /Release tag identity changed\./u,
  )
})

test('reconcileGithubRelease leaves published release untouched using git HEAD fallback and annotated tag', async t => {
  setupContext(t, {
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
    },
  })

  let packCalled = false
  mockState.runCaptureHandler = async (cmd, args) => {
    if (cmd === 'git') {
      return { code: 0, stdout: `${COMMIT_SHA.toUpperCase()}\n` }
    }
    if (args[0] === 'api' && args[1]?.includes('/git/ref/tags/')) {
      return {
        code: 0,
        stdout: JSON.stringify({ object: { sha: TAG_SHA, type: 'tag' } }),
      }
    }
    if (args[0] === 'api' && args[1]?.includes(`/git/tags/${TAG_SHA}`)) {
      return {
        code: 0,
        stdout: JSON.stringify({
          object: { sha: COMMIT_SHA.toUpperCase(), type: 'commit' },
        }),
      }
    }
    if (args[0] === 'release' && args[1] === 'view') {
      return {
        code: 0,
        stdout: JSON.stringify({
          isDraft: false,
          tagName: 'v1.2.3',
          assets: [],
        }),
      }
    }
    return { code: 1, stdout: '' }
  }

  const ok = await reconcileGithubRelease({
    packageName: '@acme/widget',
    version: '1.2.3',
    packAssets: async () => {
      packCalled = true
      return []
    },
  })

  assert.equal(ok, true)
  assert.equal(packCalled, false)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message: 'Release v1.2.3 already exists; leaving it untouched.',
    },
  ])
})

test('reconcileGithubRelease creates and publishes a new prerelease and deletes checksums.txt', async t => {
  const dir = setupContext(t, {
    changelog: '# Changelog\n\n## 1.2.3-beta.1\n\nBeta notes.\n',
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
      RELEASE_REVISION: COMMIT_SHA,
    },
    version: '1.2.3-beta.1',
  })

  const tgzPath = path.join(dir, 'widget-1.2.3-beta.1.tgz')
  const checksumPath = path.join(dir, 'checksums.txt')
  writeFileSync(tgzPath, 'tarball-bytes')
  writeFileSync(checksumPath, 'sha1: abc  widget-1.2.3-beta.1.tgz\n')

  mockState.runCaptureHandler = async (cmd, args) => {
    if (cmd === 'git') {
      return { code: 0, stdout: `${COMMIT_SHA}\n` }
    }
    if (args[0] === 'api') {
      return {
        code: 0,
        stdout: JSON.stringify({ object: { sha: COMMIT_SHA, type: 'commit' } }),
      }
    }
    if (args[0] === 'release' && args[1] === 'view') {
      return { code: 1, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }

  const ok = await reconcileGithubRelease({
    packageName: '@acme/widget',
    version: '1.2.3-beta.1',
    packAssets: async () => [tgzPath, checksumPath],
  })

  assert.equal(ok, true)
  assert.equal(existsSync(tgzPath), true)
  assert.equal(existsSync(checksumPath), false)
  assert.equal(
    readFileSync(
      path.join(os.tmpdir(), 'release-notes-1.2.3-beta.1.md'),
      'utf8',
    ),
    'Beta notes.',
  )
  const createCall = mockState.runCaptureCalls.find(
    call => call.cmd === 'gh' && call.args[1] === 'create',
  )
  assert.ok(createCall)
  assert.equal(createCall.args.includes('--prerelease'), true)
  assert.equal(createCall.args.includes('--latest=false'), true)
  assert.equal(createCall.args.includes('Widget publish'), true)

  assert.deepEqual(mockState.logs, [
    {
      level: 'success',
      message: 'Release v1.2.3-beta.1 published from the CHANGELOG entry.',
    },
  ])
})

test('reconcileGithubRelease handles create, upload, and undraft failures including uncertain readback', async t => {
  const dir = setupContext(t, {
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
      RELEASE_REVISION: COMMIT_SHA,
    },
  })
  const tgzPath = path.join(dir, 'widget-1.2.3.tgz')
  const checksumPath = path.join(dir, 'checksums.txt')

  const baseHandler = (overrides: {
    createCode?: number
    editCode?: number
    readback?: { code: number; stdout: string }
    uploadCode?: number
  }) => {
    const releaseCodes: Record<string, number> = {
      create: overrides.createCode ?? 0,
      edit: overrides.editCode ?? 0,
      upload: overrides.uploadCode ?? 0,
    }
    mockState.runCaptureHandler = async (cmd, args) => {
      if (cmd === 'git') {
        return { code: 0, stdout: `${COMMIT_SHA}\n` }
      }
      if (args[0] === 'api') {
        return {
          code: 0,
          stdout: JSON.stringify({
            object: { sha: COMMIT_SHA, type: 'commit' },
          }),
        }
      }
      const subcommand = args[1] ?? ''
      if (subcommand === 'view') {
        return args.includes('isDraft,tagName') && overrides.readback
          ? overrides.readback
          : { code: 1, stdout: '' }
      }
      return { code: releaseCodes[subcommand] ?? 0, stdout: '' }
    }
  }

  writeFileSync(tgzPath, 'tarball')
  writeFileSync(checksumPath, 'checksums')
  baseHandler({ createCode: 2 })
  assert.equal(
    await reconcileGithubRelease({
      packageName: '@acme/widget',
      version: '1.2.3',
      packAssets: async () => [tgzPath, checksumPath],
    }),
    false,
  )
  assert.equal(process.exitCode, 1)
  assert.equal(existsSync(checksumPath), false)
  assert.equal(mockState.logs.at(-1)?.message, 'gh release create failed (2)')

  process.exitCode = undefined
  mockState.logs.length = 0
  writeFileSync(checksumPath, 'checksums')
  baseHandler({ uploadCode: 3 })
  assert.equal(
    await reconcileGithubRelease({
      packageName: '@acme/widget',
      version: '1.2.3',
      packAssets: async () => [tgzPath, checksumPath],
    }),
    false,
  )
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs.at(-1)?.message, 'gh release upload failed (3)')

  process.exitCode = undefined
  mockState.logs.length = 0
  baseHandler({
    editCode: 4,
    readback: {
      code: 0,
      stdout: JSON.stringify({ isDraft: false, tagName: 'v1.2.3' }),
    },
  })
  assert.equal(
    await reconcileGithubRelease({
      packageName: '@acme/widget',
      version: '1.2.3',
      packAssets: async () => [tgzPath],
    }),
    true,
  )
  assert.equal(process.exitCode, undefined)
  assert.equal(
    mockState.logs.at(-1)?.message,
    'Release v1.2.3 is published; the undraft response was uncertain.',
  )

  process.exitCode = undefined
  mockState.logs.length = 0
  baseHandler({
    editCode: 5,
    readback: {
      code: 0,
      stdout: JSON.stringify({ isDraft: true, tagName: 'v1.2.3' }),
    },
  })
  assert.equal(
    await reconcileGithubRelease({
      packageName: '@acme/widget',
      version: '1.2.3',
      packAssets: async () => [tgzPath],
    }),
    false,
  )
  assert.equal(process.exitCode, 1)
  assert.equal(
    mockState.logs.at(-1)?.message,
    'gh release edit --draft=false failed (5)',
  )
})

test('reconcileGithubRelease resumes draft with digest-verified assets and skips upload when complete', async t => {
  const dir = setupContext(t, {
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
      RELEASE_REVISION: COMMIT_SHA,
    },
  })
  const tgzBytes = Buffer.from('verified-tarball')
  const tgzPath = path.join(dir, 'widget-1.2.3.tgz')
  writeFileSync(tgzPath, tgzBytes)

  mockState.runCaptureHandler = async (cmd, args) => {
    if (cmd === 'git') {
      return { code: 0, stdout: `${COMMIT_SHA}\n` }
    }
    if (args[0] === 'api') {
      return {
        code: 0,
        stdout: JSON.stringify({ object: { sha: COMMIT_SHA, type: 'commit' } }),
      }
    }
    if (args[0] === 'release' && args[1] === 'view') {
      return {
        code: 0,
        stdout: JSON.stringify({
          isDraft: true,
          tagName: 'v1.2.3',
          assets: [
            {
              name: 'widget-1.2.3.tgz',
              size: tgzBytes.length,
              digest: `SHA256:${sha256Hex(tgzBytes).toUpperCase()}`,
            },
          ],
        }),
      }
    }
    return { code: 0, stdout: '' }
  }

  const ok = await reconcileGithubRelease({
    packageName: '@acme/widget',
    version: '1.2.3',
    packAssets: async () => [tgzPath],
  })

  assert.equal(ok, true)
  assert.equal(
    mockState.runCaptureCalls.some(
      call => call.cmd === 'gh' && call.args[1] === 'upload',
    ),
    false,
  )
  assert.equal(mockState.logs[0]?.level, 'warn')
  assert.equal(mockState.logs[1]?.level, 'success')
})

test('reconcileGithubRelease resumes draft by downloading digestless assets and uploading missing ones', async t => {
  const dir = setupContext(t, {
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
      RELEASE_REVISION: COMMIT_SHA,
    },
  })
  const tgzBytes = Buffer.from('download-verified-tarball')
  const tgzPath = path.join(dir, 'widget-1.2.3.tgz')
  const checksumPath = path.join(dir, 'checksums.txt')
  writeFileSync(tgzPath, tgzBytes)
  writeFileSync(checksumPath, 'sha1: xyz  widget-1.2.3.tgz\n')

  mockState.runCaptureHandler = async (cmd, args) => {
    if (cmd === 'git') {
      return { code: 0, stdout: `${COMMIT_SHA}\n` }
    }
    if (args[0] === 'api') {
      return {
        code: 0,
        stdout: JSON.stringify({ object: { sha: COMMIT_SHA, type: 'commit' } }),
      }
    }
    if (args[0] === 'release' && args[1] === 'view') {
      return {
        code: 0,
        stdout: JSON.stringify({
          isDraft: true,
          tagName: 'v1.2.3',
          assets: [
            {
              name: 'widget-1.2.3.tgz',
              size: tgzBytes.length,
            },
          ],
        }),
      }
    }
    if (args[0] === 'release' && args[1] === 'download') {
      const dirIndex = args.indexOf('--dir')
      const downloadDir = args[dirIndex + 1]!
      writeFileSync(path.join(downloadDir, 'widget-1.2.3.tgz'), tgzBytes)
      return { code: 0, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }

  const ok = await reconcileGithubRelease({
    packageName: '@acme/widget',
    version: '1.2.3',
    packAssets: async () => [tgzPath, checksumPath],
  })

  assert.equal(ok, true)
  const uploadCall = mockState.runCaptureCalls.find(
    call => call.cmd === 'gh' && call.args[1] === 'upload',
  )
  assert.deepEqual(uploadCall?.args, [
    'release',
    'upload',
    'v1.2.3',
    checksumPath,
  ])
  assert.equal(existsSync(checksumPath), false)
})

test('reconcileGithubRelease refuses unsafe draft resume across all asset validation failure modes', async t => {
  const dir = setupContext(t, {
    env: {
      GITHUB_REPOSITORY: 'acme/widget',
      RELEASE_REVISION: COMMIT_SHA,
    },
  })
  const subA = path.join(dir, 'a')
  const subB = path.join(dir, 'b')
  mkdirSync(subA, { recursive: true })
  mkdirSync(subB, { recursive: true })

  const tgzBytes = Buffer.from('local-tarball-bytes')
  const tgzPath = path.join(dir, 'widget-1.2.3.tgz')
  writeFileSync(tgzPath, tgzBytes)
  const dupA = path.join(subA, 'same.tgz')
  const dupB = path.join(subB, 'same.tgz')
  writeFileSync(dupA, 'a')
  writeFileSync(dupB, 'b')

  const cases: Array<{
    assets: string[]
    downloadHandler?: (downloadDir: string) => { code: number; stdout: string }
    viewPayload: unknown
  }> = [
    {
      assets: [tgzPath],
      viewPayload: { isDraft: true, tagName: 'v1.2.3', assets: 'malformed' },
    },
    {
      assets: [dupA, dupB],
      viewPayload: { isDraft: true, tagName: 'v1.2.3', assets: [] },
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [{ name: 'unexpected.tgz', size: 10 }],
      },
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [
          { name: 'widget-1.2.3.tgz', size: tgzBytes.length },
          { name: 'widget-1.2.3.tgz', size: tgzBytes.length },
        ],
      },
    },
    {
      assets: [path.join(dir, 'missing.tgz')],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [{ name: 'missing.tgz', size: 5 }],
      },
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [{ name: 'widget-1.2.3.tgz', size: tgzBytes.length + 1 }],
      },
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [
          {
            name: 'widget-1.2.3.tgz',
            size: tgzBytes.length,
            digest: 'md5:notsha256',
          },
        ],
      },
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [{ name: 'widget-1.2.3.tgz' }],
      },
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [{ name: 'widget-1.2.3.tgz', size: tgzBytes.length }],
      },
      downloadHandler: () => ({ code: 1, stdout: '' }),
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [{ name: 'widget-1.2.3.tgz', size: tgzBytes.length }],
      },
      downloadHandler: () => ({ code: 0, stdout: '' }),
    },
    {
      assets: [tgzPath],
      viewPayload: {
        isDraft: true,
        tagName: 'v1.2.3',
        assets: [{ name: 'widget-1.2.3.tgz', size: tgzBytes.length }],
      },
      downloadHandler: downloadDir => {
        const dl = path.join(downloadDir, 'widget-1.2.3.tgz')
        writeFileSync(dl, '')
        truncateSync(dl, 536_870_913)
        return { code: 0, stdout: '' }
      },
    },
  ]

  for (const testCase of cases) {
    mockState.logs.length = 0
    mockState.runCaptureHandler = async (cmd, args) => {
      if (cmd === 'git') {
        return { code: 0, stdout: `${COMMIT_SHA}\n` }
      }
      if (args[0] === 'api') {
        return {
          code: 0,
          stdout: JSON.stringify({
            object: { sha: COMMIT_SHA, type: 'commit' },
          }),
        }
      }
      if (args[0] === 'release' && args[1] === 'view') {
        return { code: 0, stdout: JSON.stringify(testCase.viewPayload) }
      }
      if (args[0] === 'release' && args[1] === 'download') {
        const dirIndex = args.indexOf('--dir')
        const downloadDir = args[dirIndex + 1]!
        return (
          testCase.downloadHandler?.(downloadDir) ?? { code: 1, stdout: '' }
        )
      }
      return { code: 0, stdout: '' }
    }

    const ok = await reconcileGithubRelease({
      packageName: '@acme/widget',
      version: '1.2.3',
      packAssets: async () => testCase.assets,
    })
    assert.equal(ok, false)
    assert.match(
      mockState.logs.at(-1)?.message ?? '',
      /Cannot safely resume GitHub release v1\.2\.3/u,
    )
  }
})
