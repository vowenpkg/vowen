import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { RegistryVersionInfo } from '../../../../../.vowen/scripts/registry/npm/registry.mts'
import type { NpmStageCommand } from '../../../../../.vowen/scripts/registry/npm/stage-command.mts'
import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'
import { logger } from '../../../../../.vowen/scripts/registry/shared.mts'

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
}

interface SharedMockState {
  captureCalls: CaptureCall[]
  captureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
  ) => Promise<{ code: number; stdout: string }>
  resolveCommandHandler: (() => NpmStageCommand) | undefined
  trustCalls: Array<{ name: string; variant: 'abbreviated' | 'full' }>
  trustHandler: (
    name: string,
    variant: 'abbreviated' | 'full',
  ) => Promise<Record<string, RegistryVersionInfo>>
  workspaceLayoutOverride: ((root: string) => NpmWorkspaceLayout) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.npmSharedMocks')
const registrySharedUrl = new URL(
  '../../../../../.vowen/scripts/registry/shared.mts',
  import.meta.url,
).href
const stageCommandUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/stage-command.mts',
  import.meta.url,
).href
const workspaceUrl = new URL(
  '../../../../../.vowen/scripts/registry/npm/workspace.mts',
  import.meta.url,
).href

const mockState: SharedMockState = {
  captureCalls: [],
  captureHandler: async () => ({ code: 0, stdout: '[]' }),
  resolveCommandHandler: undefined,
  trustCalls: [],
  trustHandler: async () => ({}),
  workspaceLayoutOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:npm-shared-registry-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { extractFirstJson, logApproveHandoff, rootPath } from ${JSON.stringify(registrySharedUrl)}
          const state = globalThis[Symbol.for('vowen.test.npmSharedMocks')]
          export { extractFirstJson, logApproveHandoff, rootPath }
          export async function runCapture(cmd, args, cwd) {
            state.captureCalls.push({ cmd, args: [...args], cwd })
            return await state.captureHandler(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:npm-shared-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.npmSharedMocks')]
          export async function fetchVersionTrustInfo(name, variant) {
            state.trustCalls.push({ name, variant })
            return await state.trustHandler(name, variant)
          }
        `,
      }
    }
    if (url === 'mock:npm-shared-stage-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { resolveNpmStageCommand as realResolve } from ${JSON.stringify(stageCommandUrl)}
          const state = globalThis[Symbol.for('vowen.test.npmSharedMocks')]
          export function resolveNpmStageCommand(options) {
            if (state.resolveCommandHandler) {
              return state.resolveCommandHandler(options)
            }
            return realResolve(options)
          }
        `,
      }
    }
    if (url === 'mock:npm-shared-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { resolveNpmWorkspaceLayout as realResolve } from ${JSON.stringify(workspaceUrl)}
          const state = globalThis[Symbol.for('vowen.test.npmSharedMocks')]
          export function resolveNpmWorkspaceLayout(root) {
            if (state.workspaceLayoutOverride) {
              return state.workspaceLayoutOverride(root)
            }
            return realResolve(root)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/npm/shared.mts')
    ) {
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: 'mock:npm-shared-registry-shared' }
      }
      if (specifier === './registry.mts') {
        return { shortCircuit: true, url: 'mock:npm-shared-registry' }
      }
      if (specifier === './stage-command.mts') {
        return { shortCircuit: true, url: 'mock:npm-shared-stage-command' }
      }
      if (specifier === './workspace.mts') {
        return { shortCircuit: true, url: 'mock:npm-shared-workspace' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  NPM_APPROVE_COMMAND,
  NPM_APPROVE_OWNERSHIP,
  StageListAuthError,
  isStagingExpected,
  listStagedPackages,
  logNpmApproveHandoff,
  matchNpmStageUploadEvidence,
  npmScratchCwd,
  parseStageListJson,
  readPackageJson,
  readStagedShasum,
} = await import('../../../../../.vowen/scripts/registry/npm/shared.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.captureCalls = []
  mockState.captureHandler = async () => ({ code: 0, stdout: '[]' })
  mockState.resolveCommandHandler = undefined
  mockState.trustCalls = []
  mockState.trustHandler = async () => ({})
  mockState.workspaceLayoutOverride = undefined
}

const VALID_UUID = '11111111-2222-4333-8444-555555555555'
const NON_V1_8_UUID = '11111111-2222-0333-8444-555555555555'

test('logNpmApproveHandoff logs the npm approve handoff and ownership text', t => {
  const logged: string[] = []
  t.mock.method(logger, 'log', (msg: string) => {
    logged.push(msg)
  })
  logNpmApproveHandoff()
  assert.equal(logged.length, 2)
  assert.ok(logged[0]!.endsWith(`&& ${NPM_APPROVE_COMMAND}`))
  assert.equal(logged[1], NPM_APPROVE_OWNERSHIP)
})

test('npmScratchCwd returns os.tmpdir()', () => {
  assert.equal(npmScratchCwd(), os.tmpdir())
})

test('matchNpmStageUploadEvidence validates single matching UUIDv1-8 stage announcement', () => {
  const evidence = matchNpmStageUploadEvidence({
    distTag: 'latest',
    name: '@vowen/pkg',
    output: [
      `+ @vowen/other@1.0.0 (staged with id 22222222-3333-4444-8555-666666666666)`,
      `+ @vowen/pkg@1.2.3 (staged with id ${VALID_UUID})`,
      `+ @vowen/pkg@1.2.4 (staged with id 33333333-4444-4555-8666-777777777777)`,
    ].join('\n'),
    sha1: 'a'.repeat(40),
    sha512: 'sha512-abc',
    version: '1.2.3',
  })
  assert.deepEqual(evidence, {
    distTag: 'latest',
    name: '@vowen/pkg',
    stageId: VALID_UUID,
    stageSha1: 'a'.repeat(40),
    stageSha512: 'sha512-abc',
    version: '1.2.3',
  })

  // Zero matches.
  assert.throws(
    () =>
      matchNpmStageUploadEvidence({
        distTag: 'latest',
        name: '@vowen/pkg',
        output: 'nothing staged here',
        sha1: 'a'.repeat(40),
        sha512: 'sha512-abc',
        version: '1.2.3',
      }),
    /saw 0\./,
  )

  // Multiple matches.
  assert.throws(
    () =>
      matchNpmStageUploadEvidence({
        distTag: 'latest',
        name: '@vowen/pkg',
        output: [
          `+ @vowen/pkg@1.2.3 (staged with id ${VALID_UUID})`,
          `+ @vowen/pkg@1.2.3 (staged with id 22222222-3333-4444-8555-666666666666)`,
        ].join('\n'),
        sha1: 'a'.repeat(40),
        sha512: 'sha512-abc',
        version: '1.2.3',
      }),
    /saw 2\./,
  )

  // One announcement match but UUID fails version/variant validation.
  assert.throws(
    () =>
      matchNpmStageUploadEvidence({
        distTag: 'latest',
        name: '@vowen/pkg',
        output: `+ @vowen/pkg@1.2.3 (staged with id ${NON_V1_8_UUID})`,
        sha1: 'a'.repeat(40),
        sha512: 'sha512-abc',
        version: '1.2.3',
      }),
    /saw 1\./,
  )
})

test('readPackageJson resolves name, version, and repository from temp dir and default root', t => {
  resetMocks()
  t.after(resetMocks)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-npm-shared-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: '@vowen/temp-pkg',
      repository: { url: 'https://github.com/vowen/temp-pkg.git' },
      version: '4.5.6',
    }),
    'utf8',
  )

  assert.deepEqual(readPackageJson(dir), {
    name: '@vowen/temp-pkg',
    repository: { url: 'https://github.com/vowen/temp-pkg.git' },
    version: '4.5.6',
  })

  // Exercise default root parameter without coupling to the repo's real layout.
  let seenRoot: string | undefined
  mockState.workspaceLayoutOverride = root => {
    seenRoot = root
    return {
      kind: 'single',
      main: undefined,
      packages: [],
      repository: 'github:vowen/default',
      rootPath: root,
      subject: undefined,
      versionSource: {
        name: '@vowen/default',
        relManifestPath: 'package.json',
        version: '0.0.1',
      },
    }
  }
  assert.deepEqual(readPackageJson(), {
    name: '@vowen/default',
    repository: 'github:vowen/default',
    version: '0.0.1',
  })
  assert.ok(seenRoot && seenRoot.length > 0)
})

test('readStagedShasum prefers top-level shasum and falls back to dist.shasum', () => {
  assert.equal(
    readStagedShasum({ dist: { shasum: 'dist-sha' }, shasum: 'top-sha' }),
    'top-sha',
  )
  assert.equal(
    readStagedShasum({ dist: { shasum: 'dist-sha' }, shasum: '' }),
    'dist-sha',
  )
  assert.equal(readStagedShasum({ dist: { shasum: 123 } }), undefined)
  assert.equal(readStagedShasum({}), undefined)
})

test('parseStageListJson parses array and object shapes and enforces strict validation', () => {
  // Live npm array shape + ignored incomplete/null entries in non-strict mode.
  const arrayEntries = parseStageListJson(
    JSON.stringify([
      null,
      { name: 'missing-id', version: '1.0.0' },
      {
        id: 'id-1',
        packageName: '@vowen/a',
        shasum: 'sha-1',
        version: '1.0.0',
      },
      {
        dist: { shasum: 'sha-2' },
        name: '@vowen/b',
        stageId: 'id-2',
        version: 42,
      },
    ]),
  )
  assert.deepEqual(arrayEntries, [
    {
      name: '@vowen/a',
      shasum: 'sha-1',
      stageId: 'id-1',
      version: '1.0.0',
    },
    {
      name: '@vowen/b',
      shasum: 'sha-2',
      stageId: 'id-2',
      version: undefined,
    },
  ])

  // Noisy stdout wrapping a keyed-map JSON object.
  const noisy = `pnpm info line\n${JSON.stringify({
    'pkg@2.0.0': {
      name: 'pkg',
      shasum: 'sha-3',
      stageId: 'id-3',
      version: '2.0.0',
    },
  })}\ntrailing log`
  assert.deepEqual(parseStageListJson(noisy, { strict: true }), [
    {
      name: 'pkg',
      shasum: 'sha-3',
      stageId: 'id-3',
      version: '2.0.0',
    },
  ])

  // Non-strict fallback behaviors on invalid JSON, malformed extracted JSON, and primitives.
  assert.deepEqual(parseStageListJson('plain text without json'), [])
  assert.deepEqual(parseStageListJson('prefix {not valid json} suffix'), [])
  assert.deepEqual(parseStageListJson('null'), [])
  assert.deepEqual(parseStageListJson('"hello"'), [])

  // Strict mode rejects missing JSON, unparseable extracted JSON, non-objects, and incomplete entries.
  assert.throws(
    () => parseStageListJson('plain text', { strict: true }),
    /invalid JSON; wanted a complete listing/,
  )
  assert.throws(
    () => parseStageListJson('prefix {bad: json} suffix', { strict: true }),
    /invalid JSON; wanted a complete listing/,
  )
  assert.throws(
    () => parseStageListJson('null', { strict: true }),
    /invalid collection; wanted a complete listing/,
  )
  assert.throws(
    () => parseStageListJson('123', { strict: true }),
    /invalid collection; wanted a complete listing/,
  )
  assert.throws(
    () =>
      parseStageListJson(
        JSON.stringify([{ id: 'id-only', version: '1.0.0' }]),
        { strict: true },
      ),
    /incomplete identity; wanted package, version, and stage ID/,
  )
  assert.throws(
    () => parseStageListJson(JSON.stringify([null]), { strict: true }),
    /incomplete identity; wanted package, version, and stage ID/,
  )
})

test('listStagedPackages returns strict staged entries directly when exit=0 and non-empty', async t => {
  resetMocks()
  t.after(resetMocks)

  mockState.captureHandler = async () => ({
    code: 0,
    stdout: JSON.stringify([
      {
        id: VALID_UUID,
        packageName: '@vowen/pkg',
        shasum: 'a'.repeat(40),
        version: '1.0.0',
      },
    ]),
  })

  const entries = await listStagedPackages({
    resolveStageCommand: () => ({
      argsPrefix: ['npm-cli.js'],
      command: '/usr/bin/node',
      env: {},
    }),
  })
  assert.deepEqual(entries, [
    {
      name: '@vowen/pkg',
      shasum: 'a'.repeat(40),
      stageId: VALID_UUID,
      version: '1.0.0',
    },
  ])
  assert.equal(mockState.captureCalls.length, 1)
  assert.deepEqual(mockState.captureCalls[0], {
    args: ['npm-cli.js', 'stage', 'list', '--json'],
    cmd: '/usr/bin/node',
    cwd: os.tmpdir(),
  })
})

test('listStagedPackages proves auth via whoami on empty list and throws StageListAuthError without auth', async t => {
  resetMocks()
  t.after(resetMocks)

  mockState.resolveCommandHandler = () => ({
    argsPrefix: [],
    command: 'pnpm',
    env: {},
  })

  // Empty list with authenticated whoami -> returns [].
  mockState.captureHandler = async (_cmd, args) => {
    if (args.includes('whoami')) {
      return { code: 0, stdout: 'vowen-bot\n' }
    }
    return { code: 0, stdout: '[]' }
  }
  assert.deepEqual(await listStagedPackages(), [])
  assert.equal(mockState.captureCalls.length, 2)
  assert.deepEqual(mockState.captureCalls[1]!.args, ['whoami'])

  // Empty list with unauthenticated whoami -> StageListAuthError (plural entries).
  mockState.captureHandler = async (_cmd, args) => {
    if (args.includes('whoami')) {
      return { code: 1, stdout: '' }
    }
    return { code: 0, stdout: '[]' }
  }
  await assert.rejects(
    () => listStagedPackages(),
    err => {
      assert.ok(err instanceof StageListAuthError)
      assert.match(err.message, /0 parseable entries/)
      return true
    },
  )

  // Non-zero stage list with 1 parseable entry and unauthenticated whoami -> singular "entry".
  mockState.captureHandler = async (_cmd, args) => {
    if (args.includes('whoami')) {
      return { code: 2, stdout: '' }
    }
    return {
      code: 1,
      stdout: JSON.stringify([{ id: VALID_UUID, name: 'p', version: '1.0.0' }]),
    }
  }
  await assert.rejects(
    () => listStagedPackages(),
    err => {
      assert.ok(err instanceof StageListAuthError)
      assert.match(err.message, /1 parseable entry\./)
      return true
    },
  )

  // Non-zero stage list with authenticated whoami -> throws staging request failure.
  mockState.captureHandler = async (_cmd, args) => {
    if (args.includes('whoami')) {
      return { code: 0, stdout: 'vowen-bot' }
    }
    return { code: 3, stdout: '[]' }
  }
  await assert.rejects(
    () => listStagedPackages(),
    /Where: npm stage list --json\.\n\s+Saw: exit 3; wanted a successful authenticated listing\./,
  )
})

test('isStagingExpected returns true when any version has an approver and false otherwise or on error', async t => {
  resetMocks()
  t.after(resetMocks)

  mockState.trustHandler = async () => ({
    '1.0.0': {},
    '1.1.0': { approver: 'alice' },
  })
  assert.equal(await isStagingExpected('@vowen/pkg'), true)
  assert.deepEqual(mockState.trustCalls, [
    { name: '@vowen/pkg', variant: 'full' },
  ])

  mockState.trustHandler = async () => ({
    '1.0.0': { shasum: 'abc' },
  })
  assert.equal(await isStagingExpected('@vowen/pkg'), false)

  mockState.trustHandler = async () => {
    throw new Error('network error')
  }
  assert.equal(await isStagingExpected('@vowen/pkg'), false)
})
