import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface CreatedBindingArg {
  environment?: string | undefined
  repositoryName: string
  repositoryOwner: string
  workflowFilename: string
}

interface BindingRecord {
  crate: string
  environment?: string | null | undefined
  id: number
  repository_name: string
  repository_owner: string
  workflow_filename: string
}

interface RunMockState {
  created: Array<{
    binding: CreatedBindingArg
    crate: string
    token: string
  }>
  isMainModule: boolean
  listCalls: Array<{ crate: string; token: string }>
  listHandler: () => Promise<readonly BindingRecord[]>
  parsedOptions: {
    apply: boolean
    from: string
    name: string
    to: string
  }
  removed: Array<{ id: number; token: string }>
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: unknown }>
  scriptArgs: string[]
  seenScriptArgs: string[][]
  token: string | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.cargoTrustedPublisherRun')

const mockState: RunMockState = {
  created: [],
  isMainModule: true,
  listCalls: [],
  listHandler: async () => [],
  parsedOptions: {
    apply: false,
    from: 'release-old.yml',
    name: 'vowen-crate',
    to: 'release-new.yml',
  },
  removed: [],
  runMainCalls: [],
  scriptArgs: ['--crate', 'vowen-crate'],
  seenScriptArgs: [],
  token: 'crates-token-123',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../../../../template/base/conditional/cargo/scripts/vowen/cargo/trusted-publisher/run.mts',
      import.meta.url,
    ),
  ),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(TARGET_URL)) {
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:cargo-tp-script-output' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cargo-tp-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cargo-tp-run-main' }
      }
      if (specifier === '../../registry/trusted-publisher-migration-args.mts') {
        return { shortCircuit: true, url: 'mock:cargo-tp-args' }
      }
      if (specifier === '../../registry/cargo/trusted-publisher.mts') {
        return { shortCircuit: true, url: 'mock:cargo-tp-api' }
      }
      if (specifier === '../../registry/cargo/placeholder.mts') {
        return { shortCircuit: true, url: 'mock:cargo-tp-placeholder' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-tp-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherRun')]
          export function getScriptArgs() { return state.scriptArgs }
        `,
      }
    }
    if (url === 'mock:cargo-tp-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherRun')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:cargo-tp-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherRun')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:cargo-tp-args') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherRun')]
          export function parseCargoTrustedPublisherMigrationArgs(args) {
            state.seenScriptArgs.push(args)
            return state.parsedOptions
          }
        `,
      }
    }
    if (url === 'mock:cargo-tp-api') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherRun')]
          export async function createGitHubConfig(crate, binding, token) {
            state.created.push({ crate, binding, token })
          }
          export async function listGitHubConfigs(crate, token) {
            state.listCalls.push({ crate, token })
            return state.listHandler()
          }
          export async function deleteGitHubConfig(id, token) {
            state.removed.push({ id, token })
          }
        `,
      }
    }
    if (url === 'mock:cargo-tp-placeholder') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoTrustedPublisherRun')]
          export async function resolveCratesToken() { return state.token }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main } =
  await import('../../../../../../../../../template/base/conditional/cargo/scripts/vowen/cargo/trusted-publisher/run.mts')

function resetState(): void {
  mockState.created.length = 0
  mockState.listCalls.length = 0
  mockState.removed.length = 0
  mockState.seenScriptArgs.length = 0
  mockState.scriptArgs = ['--crate', 'vowen-crate']
  mockState.token = 'crates-token-123'
  mockState.parsedOptions = {
    apply: false,
    from: 'release-old.yml',
    name: 'vowen-crate',
    to: 'release-new.yml',
  }
  mockState.listHandler = async () => []
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('top-level entrypoint registers main with runMain when isMainModule is true', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.fn, main)
  assert.deepEqual(mockState.runMainCalls[0]?.meta, {
    describe:
      'migrates a Cargo trusted publisher workflow without removing unverified bindings',
    help: 'Usage: pnpm run cargo:trust:migrate --crate <name> --from <file.yml> --to <file.yml> [--apply] [--json]',
    json: 'result',
  })
})

test('main rejects when resolveCratesToken returns no token', async () => {
  resetState()
  mockState.token = undefined

  await assert.rejects(
    () => main(),
    /Sign in to crates\.io and configure a trusted-publishing token/,
  )
  assert.deepEqual(mockState.seenScriptArgs, [['--crate', 'vowen-crate']])
})

test('main plans migration without mutating bindings when apply is false', async () => {
  resetState()
  mockState.listHandler = async () => [
    {
      crate: 'vowen-crate',
      environment: 'production',
      id: 11,
      repository_name: 'vowen',
      repository_owner: 'octo',
      workflow_filename: 'release-old.yml',
    },
  ]

  const result = await main()

  assert.equal(Object.getPrototypeOf(result), null)
  assert.deepEqual(result, {
    __proto__: null,
    data: {
      from: 'release-old.yml',
      status: 'planned',
      to: 'release-new.yml',
    },
    exitCode: 0,
  })
  assert.equal(mockState.created.length, 0)
  assert.equal(mockState.removed.length, 0)
  assert.deepEqual(mockState.listCalls, [
    { crate: 'vowen-crate', token: 'crates-token-123' },
  ])
})

test('main applies migration with environment and cleans up source binding', async () => {
  resetState()
  mockState.parsedOptions.apply = true
  let phase = 0
  mockState.listHandler = async () => {
    phase += 1
    if (phase === 1) {
      return [
        {
          crate: 'vowen-crate',
          environment: 'release',
          id: 1,
          repository_name: 'repo',
          repository_owner: 'owner',
          workflow_filename: 'release-old.yml',
        },
      ]
    }
    if (phase === 2) {
      return [
        {
          crate: 'vowen-crate',
          environment: 'release',
          id: 1,
          repository_name: 'repo',
          repository_owner: 'owner',
          workflow_filename: 'release-old.yml',
        },
        {
          crate: 'vowen-crate',
          environment: 'release',
          id: 2,
          repository_name: 'repo',
          repository_owner: 'owner',
          workflow_filename: 'release-new.yml',
        },
      ]
    }
    return [
      {
        crate: 'vowen-crate',
        environment: 'release',
        id: 2,
        repository_name: 'repo',
        repository_owner: 'owner',
        workflow_filename: 'release-new.yml',
      },
    ]
  }

  const result = await main()

  assert.deepEqual(result, {
    __proto__: null,
    data: {
      from: 'release-old.yml',
      status: 'migrated',
      to: 'release-new.yml',
    },
    exitCode: 0,
  })
  assert.deepEqual(mockState.created, [
    {
      binding: {
        environment: 'release',
        repositoryName: 'repo',
        repositoryOwner: 'owner',
        workflowFilename: 'release-new.yml',
      },
      crate: 'vowen-crate',
      token: 'crates-token-123',
    },
  ])
  assert.deepEqual(mockState.removed, [{ id: 1, token: 'crates-token-123' }])
})

test('main converts null binding environment to undefined when creating replacement', async () => {
  resetState()
  mockState.parsedOptions.apply = true
  let phase = 0
  mockState.listHandler = async () => {
    phase += 1
    if (phase === 1) {
      return [
        {
          crate: 'vowen-crate',
          environment: null,
          id: 7,
          repository_name: 'repo',
          repository_owner: 'owner',
          workflow_filename: 'release-old.yml',
        },
      ]
    }
    if (phase === 2) {
      return [
        {
          crate: 'vowen-crate',
          environment: null,
          id: 7,
          repository_name: 'repo',
          repository_owner: 'owner',
          workflow_filename: 'release-old.yml',
        },
        {
          crate: 'vowen-crate',
          environment: null,
          id: 8,
          repository_name: 'repo',
          repository_owner: 'owner',
          workflow_filename: 'release-new.yml',
        },
      ]
    }
    return [
      {
        crate: 'vowen-crate',
        environment: null,
        id: 8,
        repository_name: 'repo',
        repository_owner: 'owner',
        workflow_filename: 'release-new.yml',
      },
    ]
  }

  const result = await main()

  assert.equal(result.data.status, 'migrated')
  assert.deepEqual(mockState.created, [
    {
      binding: {
        environment: undefined,
        repositoryName: 'repo',
        repositoryOwner: 'owner',
        workflowFilename: 'release-new.yml',
      },
      crate: 'vowen-crate',
      token: 'crates-token-123',
    },
  ])
  assert.deepEqual(mockState.removed, [{ id: 7, token: 'crates-token-123' }])
})
