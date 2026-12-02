import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/backup/branches/run.mts',
    import.meta.url,
  ),
)

interface RunMockState {
  normalizeCalls: Array<readonly string[]>
  pruneCalls: Array<readonly string[]>
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  stashesCalls: Array<readonly string[]>
}

const MOCK_KEY = Symbol.for('vowen.test.backupBranchesRunMocks')
const mockState: RunMockState = {
  normalizeCalls: [],
  pruneCalls: [],
  runMainCalls: [],
  scriptArgs: [],
  stashesCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:backup-run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:backup-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupBranchesRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:backup-run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupBranchesRunMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
        `,
      }
    }
    if (url === 'mock:backup-run-prune') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupBranchesRunMocks')]
          export async function runPrune(argv) {
            state.pruneCalls.push(argv)
          }
        `,
      }
    }
    if (url === 'mock:backup-run-normalize') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupBranchesRunMocks')]
          export async function runNormalize(argv) {
            state.normalizeCalls.push(argv)
          }
        `,
      }
    }
    if (url === 'mock:backup-run-stashes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.backupBranchesRunMocks')]
          export async function runStashes(argv) {
            state.stashesCalls.push(argv)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/backup/branches/run.mts')
    ) {
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:backup-run-is-main' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:backup-run-main' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:backup-run-script-output' }
      }
      if (specifier === './prune.mts') {
        return { shortCircuit: true, url: 'mock:backup-run-prune' }
      }
      if (specifier === './normalize.mts') {
        return { shortCircuit: true, url: 'mock:backup-run-normalize' }
      }
      if (specifier === './stashes.mts') {
        return { shortCircuit: true, url: 'mock:backup-run-stashes' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  BACKUP_BRANCH_SUBCOMMANDS,
  isBackupBranchSubcommand,
  main,
  runBackupBranches,
  subcommandErrorMessage,
} = await import('../../../../../.vowen/scripts/backup/branches/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.normalizeCalls = []
  mockState.pruneCalls = []
  mockState.scriptArgs = []
  mockState.stashesCalls = []
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /parked-work safety nets/)
  assert.match(entry.meta.help, /<prune\|normalize\|stashes>/)

  mockState.scriptArgs = ['prune', '--dry-run']
  await entry.fn()
  assert.deepEqual(mockState.pruneCalls, [['--dry-run']])
})

test('subcommand predicates and error messages cover known, unknown, and missing words', () => {
  assert.deepEqual(BACKUP_BRANCH_SUBCOMMANDS, ['prune', 'normalize', 'stashes'])
  assert.equal(isBackupBranchSubcommand('prune'), true)
  assert.equal(isBackupBranchSubcommand('normalize'), true)
  assert.equal(isBackupBranchSubcommand('stashes'), true)
  assert.equal(isBackupBranchSubcommand('other'), false)
  assert.equal(isBackupBranchSubcommand(''), false)

  const missingMsg = subcommandErrorMessage(undefined)
  assert.match(missingMsg, /^Missing subcommand for the backup-branch tool\./)
  assert.match(
    missingMsg,
    /Saw: no subcommand, wanted one of prune \| normalize \| stashes/,
  )

  const unknownMsg = subcommandErrorMessage('bogus')
  assert.match(unknownMsg, /^Unknown backup-branch subcommand: bogus\./)
  assert.match(
    unknownMsg,
    /Saw: bogus, wanted one of prune \| normalize \| stashes/,
  )
})

test('runBackupBranches dispatches each subcommand and rejects invalid argv', async () => {
  resetMocks()
  await assert.rejects(() => runBackupBranches([]), {
    message: /^Missing subcommand for the backup-branch tool\./,
  })
  await assert.rejects(() => runBackupBranches(['bogus', '--flag']), {
    message: /^Unknown backup-branch subcommand: bogus\./,
  })

  await runBackupBranches(['prune', '--keep', '5', '--dry-run'])
  assert.deepEqual(mockState.pruneCalls, [['--keep', '5', '--dry-run']])

  await runBackupBranches(['stashes', '--fix'])
  assert.deepEqual(mockState.stashesCalls, [['--fix']])

  await runBackupBranches(['normalize', '--repo', 'org/app'])
  assert.deepEqual(mockState.normalizeCalls, [['--repo', 'org/app']])
})

test('main forwards getScriptArgs() into runBackupBranches', async () => {
  resetMocks()
  mockState.scriptArgs = ['stashes', '--all']
  await main()
  assert.deepEqual(mockState.stashesCalls, [['--all']])
})

test('CLI entrypoint responds to --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-backup-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const res = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(res.status, 0, res.stderr)
  const parsed = JSON.parse(res.stdout) as { name: string; version: string }
  assert.equal(parsed.name, 'run.mts')
  assert.equal(parsed.version, '0.0.0')
})
