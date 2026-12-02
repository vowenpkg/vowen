import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as ReconcileRunModule from '../../../../../../.vowen/scripts/release/pipeline/reconcile/run.mts'

interface ReconcileMockState {
  calls: Array<{ args: unknown[]; fn: string }>
  ensureLocalTag: (
    tagName: string,
    commit: string | undefined,
  ) => Promise<boolean>
  packNpmReleaseAssets: (pkg: {
    name: string
    version: string
  }) => Promise<string[]>
  pushTagToOrigin: (tagName: string) => Promise<boolean>
  reconcileGithubRelease: (config: {
    packageName: string
    packAssets: () => Promise<string[]>
    version: string
  }) => Promise<boolean>
  verifyRemoteTagCommit: (
    tagName: string,
    expectedCommit: string,
  ) => Promise<boolean>
}

const MOCK_KEY = Symbol.for('vowen.release.reconcile.run.test.mocks')

const state: ReconcileMockState = {
  calls: [],
  ensureLocalTag: async () => true,
  packNpmReleaseAssets: async () => [],
  pushTagToOrigin: async () => true,
  reconcileGithubRelease: async () => true,
  verifyRemoteTagCommit: async () => true,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const RUN_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/release/pipeline/reconcile/run.mts',
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const QUERY = '?reconcile-run-test=1'

const MOCK_ASSETS_URL = `mock:reconcile-release-assets${QUERY}`
const MOCK_GIT_URL = `mock:reconcile-git${QUERY}`
const MOCK_GITHUB_URL = `mock:reconcile-github${QUERY}`

const MOCK_MODULES = new Map<string, string>([
  [
    MOCK_ASSETS_URL,
    `
const state = globalThis[Symbol.for('vowen.release.reconcile.run.test.mocks')]
export async function packNpmReleaseAssets(pkg) {
  state.calls.push({ args: [pkg], fn: 'packNpmReleaseAssets' })
  return state.packNpmReleaseAssets(pkg)
}
`,
  ],
  [
    MOCK_GIT_URL,
    `
const state = globalThis[Symbol.for('vowen.release.reconcile.run.test.mocks')]
export async function ensureLocalTag(tagName, commit) {
  state.calls.push({ args: [tagName, commit], fn: 'ensureLocalTag' })
  return state.ensureLocalTag(tagName, commit)
}
export async function pushTagToOrigin(tagName) {
  state.calls.push({ args: [tagName], fn: 'pushTagToOrigin' })
  return state.pushTagToOrigin(tagName)
}
export async function verifyRemoteTagCommit(tagName, expectedCommit) {
  state.calls.push({ args: [tagName, expectedCommit], fn: 'verifyRemoteTagCommit' })
  return state.verifyRemoteTagCommit(tagName, expectedCommit)
}
`,
  ],
  [
    MOCK_GITHUB_URL,
    `
const state = globalThis[Symbol.for('vowen.release.reconcile.run.test.mocks')]
export async function reconcileGithubRelease(config) {
  state.calls.push({ args: [config], fn: 'reconcileGithubRelease' })
  return state.reconcileGithubRelease(config)
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      if (specifier === '../../../registry/npm/release-assets.mts') {
        return { shortCircuit: true, url: MOCK_ASSETS_URL }
      }
      if (specifier === '../../git/reconcile.mts') {
        return { shortCircuit: true, url: MOCK_GIT_URL }
      }
      if (specifier === '../../github/reconcile.mts') {
        return { shortCircuit: true, url: MOCK_GITHUB_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const reconcileRun = (await import(RUN_URL)) as typeof ReconcileRunModule

function resetState(t: test.TestContext): void {
  state.calls = []
  state.ensureLocalTag = async () => true
  state.packNpmReleaseAssets = async () => []
  state.pushTagToOrigin = async () => true
  state.reconcileGithubRelease = async () => true
  state.verifyRemoteTagCommit = async () => true
  t.after(() => {
    state.calls = []
  })
}

test('ensureTag checks local tag creation and origin push', async t => {
  resetState(t)

  state.ensureLocalTag = async () => false
  assert.equal(await reconcileRun.ensureTag({ version: '1.2.3' }), false)
  assert.deepEqual(state.calls, [
    { args: ['v1.2.3', undefined], fn: 'ensureLocalTag' },
  ])

  state.calls = []
  state.ensureLocalTag = async () => true
  state.pushTagToOrigin = async () => false
  assert.equal(
    await reconcileRun.ensureTag({ version: '1.2.3' }, { commit: 'abc123' }),
    false,
  )
  assert.deepEqual(state.calls, [
    { args: ['v1.2.3', 'abc123'], fn: 'ensureLocalTag' },
    { args: ['v1.2.3'], fn: 'pushTagToOrigin' },
  ])

  state.calls = []
  state.pushTagToOrigin = async () => true
  assert.equal(
    await reconcileRun.ensureTag({ version: '2.0.0' }, { commit: 'def456' }),
    true,
  )
  assert.deepEqual(state.calls, [
    { args: ['v2.0.0', 'def456'], fn: 'ensureLocalTag' },
    { args: ['v2.0.0'], fn: 'pushTagToOrigin' },
  ])
})

test('ensureGithubRelease forwards packAssets or defaults to packNpmReleaseAssets', async t => {
  resetState(t)

  const pkg = { name: '@vowen/demo', version: '1.4.0' }
  state.packNpmReleaseAssets = async () => ['/tmp/demo.tgz']
  state.reconcileGithubRelease = async config => {
    const assets = await config.packAssets()
    assert.deepEqual(assets, ['/tmp/demo.tgz'])
    return true
  }

  assert.equal(await reconcileRun.ensureGithubRelease(pkg), true)
  assert.equal(state.calls[0]?.fn, 'reconcileGithubRelease')
  assert.equal(state.calls[1]?.fn, 'packNpmReleaseAssets')
  assert.deepEqual(state.calls[1]?.args, [pkg])

  state.calls = []
  const customPack = async () => ['/tmp/custom.tgz']
  state.reconcileGithubRelease = async config => {
    assert.equal(config.packageName, '@vowen/demo')
    assert.equal(config.version, '1.4.0')
    assert.equal(config.packAssets, customPack)
    return false
  }
  assert.equal(
    await reconcileRun.ensureGithubRelease(pkg, { packAssets: customPack }),
    false,
  )
})

test('verifyReservedTag delegates to verifyRemoteTagCommit with v-prefixed tag', async t => {
  resetState(t)

  state.verifyRemoteTagCommit = async () => true
  assert.equal(
    await reconcileRun.verifyReservedTag({ version: '3.1.0' }, 'deadbeef'),
    true,
  )
  assert.deepEqual(state.calls, [
    { args: ['v3.1.0', 'deadbeef'], fn: 'verifyRemoteTagCommit' },
  ])

  state.verifyRemoteTagCommit = async () => false
  assert.equal(
    await reconcileRun.verifyReservedTag({ version: '3.1.0' }, 'deadbeef'),
    false,
  )
})

test('ensureTagAndRelease short-circuits when ensureTag fails and reconciles release when it succeeds', async t => {
  resetState(t)

  const pkg = { name: '@vowen/demo', version: '4.0.0' }
  state.pushTagToOrigin = async () => false
  assert.equal(await reconcileRun.ensureTagAndRelease(pkg), false)
  assert.equal(
    state.calls.some(call => call.fn === 'reconcileGithubRelease'),
    false,
  )

  state.calls = []
  state.pushTagToOrigin = async () => true
  const customPack = async () => ['/tmp/a.tgz']
  state.reconcileGithubRelease = async config => {
    assert.equal(config.packAssets, customPack)
    return true
  }
  assert.equal(
    await reconcileRun.ensureTagAndRelease(pkg, {
      commit: 'cafebabe',
      packAssets: customPack,
    }),
    true,
  )
  assert.deepEqual(
    state.calls.map(call => call.fn),
    ['ensureLocalTag', 'pushTagToOrigin', 'reconcileGithubRelease'],
  )
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})
