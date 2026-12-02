import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as PublisherSourceModule from '../../../../../../.vowen/scripts/registry/npm/settings/publisher-source.mts'

interface RemoteReadResult {
  reason?: string | undefined
  status: 'absent' | 'error' | 'found'
  text?: string | undefined
}

interface MockState {
  readRemoteCalls: Array<{
    filePath: string
    member: { name: string; owner: string }
  }>
  readRemoteImpl?:
    | ((
        member: { name: string; owner: string },
        filePath: string,
      ) => Promise<RemoteReadResult>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.registry.publisher-source.test.mocks')
const mockState: MockState = {
  readRemoteCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const PUBLISHER_SOURCE_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/settings/publisher-source.mts',
)
const PUBLISHER_SOURCE_URL = pathToFileURL(PUBLISHER_SOURCE_PATH).href
const MOCK_MEMBER_PROBE_URL = 'mock:publisher-source-member-probe?test=1'

const MOCK_MEMBER_PROBE_SOURCE = `
const state = globalThis[Symbol.for('vowen.registry.publisher-source.test.mocks')]
export async function readMemberRepoFile(member, filePath) {
  state.readRemoteCalls.push({ member, filePath })
  if (state.readRemoteImpl) {
    return await state.readRemoteImpl(member, filePath)
  }
  return { status: 'absent' }
}
`

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_MEMBER_PROBE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: MOCK_MEMBER_PROBE_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === PUBLISHER_SOURCE_URL &&
      specifier === '../../../release/member-probe.mts'
    ) {
      return { shortCircuit: true, url: MOCK_MEMBER_PROBE_URL }
    }
    return nextResolve(specifier, context)
  },
})

const publisherSource = (await import(
  PUBLISHER_SOURCE_URL
)) as typeof PublisherSourceModule

function setupTempRepo(
  t: test.TestContext,
  repository?: string,
): { outsideDir: string; repoDir: string } {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-publisher-source-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))

  const repoDir = path.join(base, 'repo')
  const outsideDir = path.join(base, 'outside')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  const pkg = repository
    ? { name: 'test-pkg', repository }
    : { name: 'test-pkg' }
  writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify(pkg), 'utf8')
  return { outsideDir, repoDir }
}

test('publisherNapiPlatforms validates config shapes and returns platforms', () => {
  for (const invalid of [null, 'string', 42, []]) {
    assert.throws(
      () => publisherSource.publisherNapiPlatforms(invalid),
      error =>
        error instanceof TypeError &&
        /Publisher configuration is invalid/.test(error.message),
    )
  }

  assert.deepEqual(publisherSource.publisherNapiPlatforms({}), [])
  assert.deepEqual(
    publisherSource.publisherNapiPlatforms({ name: 'example' }),
    [],
  )

  for (const invalidNapi of [
    { napi: null },
    { napi: 'bad' },
    { napi: {} },
    { napi: { platforms: 'darwin-arm64' } },
    { napi: { platforms: [123] } },
    { napi: { platforms: [''] } },
  ]) {
    assert.throws(
      () => publisherSource.publisherNapiPlatforms(invalidNapi),
      error =>
        error instanceof TypeError &&
        /NAPI publisher configuration is invalid/.test(error.message),
    )
  }

  assert.deepEqual(
    publisherSource.publisherNapiPlatforms({
      napi: { platforms: ['darwin-arm64', 'linux-x64-gnu'] },
    }),
    ['darwin-arm64', 'linux-x64-gnu'],
  )
  assert.deepEqual(
    publisherSource.publisherNapiPlatforms({ napi: { platforms: [] } }),
    [],
  )
})

test('currentPublisherRepository resolves contained GitHub slugs and rejects uncontained manifests', t => {
  const { outsideDir, repoDir } = setupTempRepo(
    t,
    'git+https://github.com/example-org/example-repo.git',
  )
  assert.equal(
    publisherSource.currentPublisherRepository(repoDir),
    'example-org/example-repo',
  )

  const noRepo = setupTempRepo(t)
  assert.equal(
    publisherSource.currentPublisherRepository(noRepo.repoDir),
    undefined,
  )

  const outsideManifest = path.join(outsideDir, 'package.json')
  writeFileSync(
    outsideManifest,
    JSON.stringify({ repository: 'example-org/escape' }),
    'utf8',
  )
  const escapedRepo = path.join(outsideDir, 'escaped-repo')
  mkdirSync(escapedRepo, { recursive: true })
  symlinkSync(outsideManifest, path.join(escapedRepo, 'package.json'))

  assert.throws(
    () => publisherSource.currentPublisherRepository(escapedRepo),
    error =>
      error instanceof TypeError &&
      /Publisher repository cannot be read/.test(error.message),
  )
})

test('readPublisherNapiPlatforms rejects invalid repository identifiers', async () => {
  for (const bad of [
    '',
    'invalid',
    'owner/',
    '/repo',
    '-owner/repo',
    'a/b/c',
  ]) {
    await assert.rejects(
      () => publisherSource.readPublisherNapiPlatforms(bad),
      error =>
        error instanceof TypeError &&
        /Publisher repository is invalid/.test(error.message),
    )
  }
})

test('readPublisherNapiPlatforms reads local vowen.json and rejects uncontained config symlinks', async t => {
  const { outsideDir, repoDir } = setupTempRepo(t, 'example-org/local-repo')
  const configDir = path.join(repoDir, '.config', 'repo')
  mkdirSync(configDir, { recursive: true })
  writeFileSync(
    path.join(configDir, 'vowen.json'),
    JSON.stringify({ napi: { platforms: ['win32-x64-msvc'] } }),
    'utf8',
  )

  const platforms = await publisherSource.readPublisherNapiPlatforms(
    'example-org/local-repo',
    { repoRoot: repoDir },
  )
  assert.deepEqual(platforms, ['win32-x64-msvc'])

  const escaped = setupTempRepo(t, 'example-org/escaped-config')
  const outsideConfig = path.join(outsideDir, 'vowen.json')
  writeFileSync(
    outsideConfig,
    JSON.stringify({ napi: { platforms: ['darwin-arm64'] } }),
    'utf8',
  )
  const escapedConfigDir = path.join(escaped.repoDir, '.config', 'repo')
  mkdirSync(escapedConfigDir, { recursive: true })
  symlinkSync(outsideConfig, path.join(escapedConfigDir, 'vowen.json'))

  await assert.rejects(
    () =>
      publisherSource.readPublisherNapiPlatforms('example-org/escaped-config', {
        repoRoot: escaped.repoDir,
      }),
    error =>
      error instanceof TypeError &&
      /Publisher configuration cannot be read\. Where: vowen\.json/.test(
        error.message,
      ),
  )
})

test('readPublisherNapiPlatforms falls back to remote read and validates remote results', async t => {
  mockState.readRemoteCalls = []
  mockState.readRemoteImpl = undefined
  t.after(() => {
    mockState.readRemoteCalls = []
    mockState.readRemoteImpl = undefined
  })

  const { repoDir } = setupTempRepo(t, 'example-org/local-repo')

  const customPlatforms = await publisherSource.readPublisherNapiPlatforms(
    'example-org/remote-repo',
    {
      async readRemote(member, filePath) {
        assert.deepEqual(member, {
          name: 'remote-repo',
          owner: 'example-org',
        })
        assert.equal(filePath, '.config/repo/vowen.json')
        return {
          status: 'found',
          text: JSON.stringify({ napi: { platforms: ['linux-arm64-gnu'] } }),
        }
      },
      repoRoot: repoDir,
    },
  )
  assert.deepEqual(customPlatforms, ['linux-arm64-gnu'])

  mockState.readRemoteImpl = async () => ({
    status: 'found',
    text: JSON.stringify({ napi: { platforms: ['darwin-x64'] } }),
  })
  const defaultRemotePlatforms =
    await publisherSource.readPublisherNapiPlatforms(
      'other-org/default-remote-repo',
    )
  assert.deepEqual(defaultRemotePlatforms, ['darwin-x64'])
  assert.deepEqual(mockState.readRemoteCalls, [
    {
      filePath: '.config/repo/vowen.json',
      member: { name: 'default-remote-repo', owner: 'other-org' },
    },
  ])

  await assert.rejects(
    () =>
      publisherSource.readPublisherNapiPlatforms('example-org/missing-repo', {
        async readRemote() {
          return { status: 'absent' }
        },
        repoRoot: repoDir,
      }),
    error =>
      error instanceof TypeError &&
      /Saw absent, wanted published configuration/.test(error.message),
  )

  await assert.rejects(
    () =>
      publisherSource.readPublisherNapiPlatforms('example-org/empty-repo', {
        async readRemote() {
          return { status: 'found', text: undefined }
        },
        repoRoot: repoDir,
      }),
    error =>
      error instanceof TypeError &&
      /Saw found, wanted published configuration/.test(error.message),
  )
})
