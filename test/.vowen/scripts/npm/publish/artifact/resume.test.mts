import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'

import { withEnv } from '../../../../../../.vowen/scripts/env/rewire.mts'
import type { PreparedNpmReleaseArtifact } from '../../../../../../.vowen/scripts/npm/publish/artifact/prepare.mts'

const MOCK_KEY = Symbol.for('vowen.test.resumeArtifactMocks')

const SOURCE_SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2'
const WORKFLOW_PATH = '.github/workflows/release-npm.yml'

interface ResumeMockState {
  readSource: () => Promise<{
    files: string[]
    sourceSha: string
    version: string
  }>
  resolveLayout: (root: string) => {
    kind: string
    subject?: { name: string; version: string; private: boolean }
  }
  reserveIdentity: (identity: unknown) => Promise<void>
  ensureTag: (
    pkg: { version: string },
    opts?: { commit?: string },
  ) => Promise<boolean>
  verifyReservedTag: (
    pkg: { version: string },
    commit: string,
  ) => Promise<boolean>
  prepareProducer: (
    expected: unknown,
    options?: { cwd?: string },
  ) => Promise<PreparedNpmReleaseArtifact>
}

function unconfiguredMock(name: string): never {
  throw new Error(`Unexpected call to unconfigured mock: ${name}`)
}

const mockState: ResumeMockState = {
  ensureTag: async () => unconfiguredMock('ensureTag'),
  prepareProducer: async () => unconfiguredMock('prepareProducer'),
  readSource: async () => unconfiguredMock('readSource'),
  reserveIdentity: async () => unconfiguredMock('reserveIdentity'),
  resolveLayout: () => unconfiguredMock('resolveLayout'),
  verifyReservedTag: async () => unconfiguredMock('verifyReservedTag'),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:resume-bump') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.resumeArtifactMocks')]
          export async function readReservedNpmReleaseSource() {
            return state.readSource()
          }
        `,
      }
    }
    if (url === 'mock:resume-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.resumeArtifactMocks')]
          export function resolveNpmWorkspaceLayout(root) {
            return state.resolveLayout(root)
          }
        `,
      }
    }
    if (url === 'mock:resume-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const rootPath = '/mock/repo/root'
        `,
      }
    }
    if (url === 'mock:resume-record-npm') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.resumeArtifactMocks')]
          export async function reserveNpmReleaseIdentity(identity) {
            return state.reserveIdentity(identity)
          }
        `,
      }
    }
    if (url === 'mock:resume-reconcile') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.resumeArtifactMocks')]
          export async function ensureTag(pkg, options) {
            return state.ensureTag(pkg, options)
          }
          export async function verifyReservedTag(pkg, commit) {
            return state.verifyReservedTag(pkg, commit)
          }
        `,
      }
    }
    if (url === 'mock:resume-producer') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.resumeArtifactMocks')]
          export async function prepareNpmArtifactProducer(expected, options) {
            return state.prepareProducer(expected, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/npm/publish/artifact/resume.mts',
      )
    ) {
      if (specifier === '../../../registry/npm/bump.mts') {
        return { shortCircuit: true, url: 'mock:resume-bump' }
      }
      if (specifier === '../../../registry/npm/workspace.mts') {
        return { shortCircuit: true, url: 'mock:resume-workspace' }
      }
      if (specifier === '../../../registry/shared.mts') {
        return { shortCircuit: true, url: 'mock:resume-shared' }
      }
      if (specifier === '../../../release/record/npm.mts') {
        return { shortCircuit: true, url: 'mock:resume-record-npm' }
      }
      if (specifier === '../../../release/pipeline/reconcile/run.mts') {
        return { shortCircuit: true, url: 'mock:resume-reconcile' }
      }
      if (specifier === './producer.mts') {
        return { shortCircuit: true, url: 'mock:resume-producer' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { prepareReservedNpmArtifact, withVerifiedNpmArtifactBuild } =
  await import('../../../../../../.vowen/scripts/npm/publish/artifact/resume.mts')

test.after(() => {
  hooks.deregister()
})

function makePreparedArtifact(): PreparedNpmReleaseArtifact {
  return {
    cleanup: async () => undefined,
    packTarball: async () => '/tmp/package.tgz',
    packageSha256: 'c'.repeat(64),
    selected: {
      appleTeamId: 'TEAM123456',
      artifactId: 777,
      packageName: 'vowen',
      packageVersion: '1.2.3',
      qualificationRunAttempt: 1,
      repository: 'vowen-org/vowen',
      runAttempt: 1,
      runId: 501,
      sourceSha: SOURCE_SHA,
      workflowPath: WORKFLOW_PATH,
    },
  }
}

test('prepareReservedNpmArtifact validates workflow environment, workspace, tags, and prepares producer', async () => {
  await withEnv({ GITHUB_ACTIONS: 'false' }, async () => {
    await assert.rejects(
      () => prepareReservedNpmArtifact(WORKFLOW_PATH),
      /Signed npm artifact production requires the release workflow\./,
    )
  })

  mockState.readSource = async () => ({
    files: ['package.json'],
    sourceSha: SOURCE_SHA,
    version: '1.2.3',
  })
  mockState.resolveLayout = () => ({
    kind: 'single',
    subject: { name: 'vowen', private: false, version: '1.2.3' },
  })
  await withEnv({ GITHUB_ACTIONS: 'true' }, async () => {
    await assert.rejects(
      () => prepareReservedNpmArtifact(WORKFLOW_PATH),
      /Signed npm artifacts require one unchanged reserved package\./,
    )
  })

  mockState.readSource = async () => ({
    files: [],
    sourceSha: SOURCE_SHA,
    version: '1.2.3',
  })
  for (const badLayout of [
    { kind: 'multi' },
    { kind: 'single' },
    {
      kind: 'single',
      subject: { name: 'vowen', private: false, version: '9.9.9' },
    },
    {
      kind: 'single',
      subject: { name: 'vowen', private: true, version: '1.2.3' },
    },
  ]) {
    mockState.resolveLayout = () => badLayout
    await withEnv({ GITHUB_ACTIONS: 'true' }, async () => {
      await assert.rejects(
        () => prepareReservedNpmArtifact(WORKFLOW_PATH),
        /Signed npm artifacts require one unchanged reserved package\./,
      )
    })
  }

  mockState.resolveLayout = () => ({
    kind: 'single',
    subject: { name: 'vowen', private: false, version: '1.2.3' },
  })
  await withEnv(
    {
      APPLE_TEAM_ID: undefined,
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: undefined,
    },
    async () => {
      await assert.rejects(
        () => prepareReservedNpmArtifact(WORKFLOW_PATH),
        /Invalid npm artifact receipt\./,
      )
    },
  )

  const calls: string[] = []
  mockState.reserveIdentity = async identity => {
    calls.push(`reserve:${JSON.stringify(identity)}`)
  }
  mockState.ensureTag = async () => false
  await withEnv(
    {
      APPLE_TEAM_ID: 'TEAM123456',
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: 'vowen-org/vowen',
    },
    async () => {
      await assert.rejects(
        () => prepareReservedNpmArtifact(WORKFLOW_PATH),
        /Signed npm artifact source tag could not be verified\./,
      )
    },
  )

  mockState.ensureTag = async () => true
  mockState.verifyReservedTag = async () => false
  await withEnv(
    {
      APPLE_TEAM_ID: 'TEAM123456',
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: 'vowen-org/vowen',
    },
    async () => {
      await assert.rejects(
        () => prepareReservedNpmArtifact(WORKFLOW_PATH),
        /Signed npm artifact source tag could not be verified\./,
      )
    },
  )

  const prepared = makePreparedArtifact()
  mockState.verifyReservedTag = async (pkg, commit) => {
    assert.deepEqual(pkg, { version: '1.2.3' })
    assert.equal(commit, SOURCE_SHA)
    return true
  }
  mockState.prepareProducer = async (expected, options) => {
    assert.deepEqual(expected, {
      appleTeamId: 'TEAM123456',
      packageName: 'vowen',
      packageVersion: '1.2.3',
      repository: 'vowen-org/vowen',
      sourceSha: SOURCE_SHA,
      workflowPath: WORKFLOW_PATH,
    })
    assert.deepEqual(options, { cwd: '/mock/repo/root' })
    return prepared
  }

  const result = await withEnv(
    {
      APPLE_TEAM_ID: 'TEAM123456',
      GITHUB_ACTIONS: 'true',
      GITHUB_REPOSITORY: 'vowen-org/vowen',
    },
    () => prepareReservedNpmArtifact(WORKFLOW_PATH),
  )
  assert.equal(result, prepared)
  assert.equal(calls.length >= 1, true)
})

test('withVerifiedNpmArtifactBuild scopes VOWEN_VERIFIED_PUBLISH_BUILD_SHA and restores prior value', async t => {
  const key = 'VOWEN_VERIFIED_PUBLISH_BUILD_SHA'
  const hadOriginal = Object.prototype.hasOwnProperty.call(process.env, key)
  const original = process.env[key]
  t.after(() => {
    if (hadOriginal && original !== undefined) {
      process.env[key] = original
    } else {
      delete process.env[key]
    }
  })

  delete process.env[key]
  const direct = await withVerifiedNpmArtifactBuild(undefined, async () => {
    assert.equal(process.env[key], undefined)
    return 'no-artifact'
  })
  assert.equal(direct, 'no-artifact')

  const prepared = makePreparedArtifact()
  const scoped = await withVerifiedNpmArtifactBuild(prepared, async () => {
    assert.equal(process.env[key], SOURCE_SHA)
    return 'with-artifact'
  })
  assert.equal(scoped, 'with-artifact')
  assert.equal(Object.prototype.hasOwnProperty.call(process.env, key), false)

  process.env[key] = 'previous-sha'
  await assert.rejects(
    () =>
      withVerifiedNpmArtifactBuild(prepared, async () => {
        assert.equal(process.env[key], SOURCE_SHA)
        throw new Error('operation failed')
      }),
    /operation failed/,
  )
  assert.equal(process.env[key], 'previous-sha')
})
