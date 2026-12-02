import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const MOCK_KEY = Symbol.for('vowen.test.cancelCliMocks')

interface CancelMockState {
  isMainModule: boolean
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: unknown }>
  cancelCalls: Array<{ repository: string; runId: number; dryRun: boolean }>
  cancelResult: string
  cancelError: Error | undefined
}

const mockState: CancelMockState = {
  isMainModule: true,
  runMainCalls: [],
  cancelCalls: [],
  cancelResult: 'Cancellation requested for vowen-org/vowen run 42.',
  cancelError: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cancel-is-main-module') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cancelCliMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:cancel-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cancelCliMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:cancel-npm-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cancelCliMocks')]
          export async function cancelNpmRun(config) {
            state.cancelCalls.push(config)
            if (state.cancelError) {
              throw state.cancelError
            }
            return config.dryRun
              ? \`[dry-run] Cancel \${config.repository} run \${config.runId}.\`
              : state.cancelResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/npm/publish/cancel.mts')) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:cancel-is-main-module' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:cancel-run-main' }
      }
      if (specifier === '../../registry/npm/cancel-run.mts') {
        return { shortCircuit: true, url: 'mock:cancel-npm-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../../.vowen/scripts/npm/publish/cancel.mts')

test.after(() => {
  hooks.deregister()
})

test('cancel.mts registers main with runMain when loaded as entrypoint', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  assert.equal(mockState.runMainCalls[0]?.fn, main)
  const meta = mockState.runMainCalls[0]?.meta as {
    describe?: string
    json?: string
  }
  assert.equal(meta.describe, 'cancels an npm workflow run')
  assert.equal(meta.json, 'result')
})

test('cancel.mts main parses flags, calls cancelNpmRun, and validates required args', async t => {
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
    mockState.cancelCalls.length = 0
    mockState.cancelError = undefined
  })

  process.argv = [
    process.execPath,
    'cancel.mts',
    '--repository',
    'vowen-org/vowen',
    '--run-id',
    '42',
    '--json',
  ]
  const liveResult = await main()
  assert.deepEqual(liveResult, {
    exitCode: 0,
    data: 'Cancellation requested for vowen-org/vowen run 42.',
  })
  assert.deepEqual(mockState.cancelCalls[0], {
    repository: 'vowen-org/vowen',
    runId: 42,
    dryRun: false,
  })

  process.argv = [
    process.execPath,
    'cancel.mts',
    '--repository',
    'vowen-org/vowen',
    '--run-id',
    '99',
    '--dry-run',
  ]
  const dryResult = await main()
  assert.deepEqual(dryResult, {
    exitCode: 0,
    data: '[dry-run] Cancel vowen-org/vowen run 99.',
  })
  assert.deepEqual(mockState.cancelCalls[1], {
    repository: 'vowen-org/vowen',
    runId: 99,
    dryRun: true,
  })

  process.argv = [
    process.execPath,
    'cancel.mts',
    '--repository',
    'vowen-org/vowen',
  ]
  await assert.rejects(() => main(), /Cancellation target is incomplete\./)

  process.argv = [process.execPath, 'cancel.mts', '--run-id', '42']
  await assert.rejects(() => main(), /Cancellation target is incomplete\./)
})

test('cancel.mts executes end-to-end as a CLI subprocess with mocked github-dispatch', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-cancel-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export async function requestGithubDispatchApi() { return Buffer.from("{}") }'
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/registry/npm/cancel-run.mts') && specifier === '../github-dispatch.mts') {
      return { shortCircuit: true, url: 'mock:github-dispatch' }
    }
    return nextResolve(specifier, context)
  },
})\n`,
  )

  const scriptPath = fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/npm/publish/cancel.mts',
      import.meta.url,
    ),
  )

  const describeResult = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /cancels an npm workflow run/)

  const dryRunResult = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      scriptPath,
      '--repository',
      'vowen-org/vowen',
      '--run-id',
      '77',
      '--dry-run',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  assert.equal(dryRunResult.status, 0, dryRunResult.stderr)
  const parsed = JSON.parse(dryRunResult.stdout) as {
    exitCode: number
    data: string
  }
  assert.equal(parsed.exitCode, 0)
  assert.equal(parsed.data, '[dry-run] Cancel vowen-org/vowen run 77.')
})
