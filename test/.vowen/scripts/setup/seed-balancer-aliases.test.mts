import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  idealSeedEnv,
  modelPickerRows,
  repoSettingsLocalPath,
} from '../../../../packages/ai/catalog/hooks/vowen/model-fallback/index.mts'

interface MockState {
  logs: string[]
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.seedBalancerMocks')
const mockState: MockState = {
  logs: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:seed-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.seedBalancerMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
          }
        `,
      }
    }
    if (url === 'mock:seed-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.seedBalancerMocks')]
          export function getScriptLogger() {
            return {
              log(message) {
                state.logs.push(String(message))
              },
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/seed-balancer-aliases.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:seed-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:seed-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { main, pendingSeedKeys, repoOptsIntoBalancer, setupBalancerAliases } =
  await import('../../../../.vowen/scripts/setup/seed-balancer-aliases.mts')

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-seed-balancer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeSharedSettings(dir: string, content: unknown): void {
  const claudeDir = path.join(dir, '.claude')
  mkdirSync(claudeDir, { recursive: true })
  const raw = typeof content === 'string' ? content : JSON.stringify(content)
  writeFileSync(path.join(claudeDir, 'settings.json'), raw, 'utf8')
}

test('repoOptsIntoBalancer handles missing, malformed, and non-opted-in settings', t => {
  const dir = makeTempRepo(t)
  assert.equal(repoOptsIntoBalancer(dir), false)

  writeSharedSettings(dir, '{not-json')
  assert.equal(repoOptsIntoBalancer(dir), false)

  writeSharedSettings(dir, ['not-an-object'])
  assert.equal(repoOptsIntoBalancer(dir), false)

  writeSharedSettings(dir, { env: 'not-an-object' })
  assert.equal(repoOptsIntoBalancer(dir), false)

  writeSharedSettings(dir, { env: { AI_BALANCER_ENABLED: '0' } })
  assert.equal(repoOptsIntoBalancer(dir), false)

  writeSharedSettings(dir, { env: { AI_BALANCER_ENABLED: '1' } })
  assert.equal(repoOptsIntoBalancer(dir), true)
})

test('pendingSeedKeys returns absent keys using default or custom seed', () => {
  const defaultSeed = idealSeedEnv()
  const allKeys = Object.keys(defaultSeed)
  assert.ok(allKeys.length > 0)
  assert.deepEqual(pendingSeedKeys({}), allKeys)

  const partialEnv = { [allKeys[0]!]: 'custom-model' }
  assert.deepEqual(pendingSeedKeys(partialEnv), allKeys.slice(1))

  assert.deepEqual(pendingSeedKeys({ A: '1' }, { A: '1', B: '2' }), ['B'])
  assert.deepEqual(pendingSeedKeys({ A: '1', B: '2' }, { A: '1', B: '2' }), [])
})

test('setupBalancerAliases skips non-opted-in repos, corrupt local files, and local opt-outs', t => {
  const nonOptIn = makeTempRepo(t)
  assert.deepEqual(setupBalancerAliases(nonOptIn), [])

  const corruptRepo = makeTempRepo(t)
  writeSharedSettings(corruptRepo, { env: { AI_BALANCER_ENABLED: '1' } })
  const corruptLocalPath = repoSettingsLocalPath(corruptRepo)
  writeFileSync(corruptLocalPath, '{corrupt', 'utf8')
  assert.deepEqual(setupBalancerAliases(corruptRepo), [])
  assert.equal(readFileSync(corruptLocalPath, 'utf8'), '{corrupt')

  const localOptOutRepo = makeTempRepo(t)
  writeSharedSettings(localOptOutRepo, { env: { AI_BALANCER_ENABLED: '1' } })
  const optOutLocalPath = repoSettingsLocalPath(localOptOutRepo)
  writeFileSync(
    optOutLocalPath,
    JSON.stringify({ env: { AI_BALANCER_ENABLED: '0' } }),
    'utf8',
  )
  assert.deepEqual(setupBalancerAliases(localOptOutRepo), [])
})

test('setupBalancerAliases seeds missing env keys and modelPicker without clobbering existing values', t => {
  const dir = makeTempRepo(t)
  writeSharedSettings(dir, { env: { AI_BALANCER_ENABLED: '1' } })
  const localPath = repoSettingsLocalPath(dir)

  // --check reports pending keys without writing settings.local.json.
  const seed = idealSeedEnv()
  const seedKeys = Object.keys(seed)
  const expectedPending = [...seedKeys, 'modelPicker']
  assert.deepEqual(setupBalancerAliases(dir, { check: true }), expectedPending)
  assert.equal(existsSync(localPath), false)

  // First real run writes all ideal keys and modelPicker.
  assert.deepEqual(setupBalancerAliases(dir), expectedPending)
  const written = JSON.parse(readFileSync(localPath, 'utf8')) as {
    env: Record<string, string>
    modelPicker: { options: unknown[] }
  }
  assert.deepEqual(written.env, { ...seed })
  assert.deepEqual(written.modelPicker, { options: modelPickerRows() })

  // Re-running when fully seeded is a no-op.
  assert.deepEqual(setupBalancerAliases(dir), [])

  // Non-plain-object local file is treated as an empty doc and replaced cleanly.
  const arrayRepo = makeTempRepo(t)
  writeSharedSettings(arrayRepo, { env: { AI_BALANCER_ENABLED: '1' } })
  const arrayLocalPath = repoSettingsLocalPath(arrayRepo)
  writeFileSync(arrayLocalPath, '["unexpected"]', 'utf8')
  assert.deepEqual(setupBalancerAliases(arrayRepo), expectedPending)
  const arrayWritten = JSON.parse(readFileSync(arrayLocalPath, 'utf8')) as {
    env: Record<string, string>
  }
  assert.deepEqual(arrayWritten.env, { ...seed })

  // Existing hand-set env key and existing modelPicker are preserved.
  const partialRepo = makeTempRepo(t)
  writeSharedSettings(partialRepo, { env: { AI_BALANCER_ENABLED: '1' } })
  const partialLocalPath = repoSettingsLocalPath(partialRepo)
  const customPicker = { options: [{ label: 'Custom', model: 'custom' }] }
  const keptKey = seedKeys[0]!
  writeFileSync(
    partialLocalPath,
    JSON.stringify({
      env: { [keptKey]: 'user-override' },
      modelPicker: customPicker,
    }),
    'utf8',
  )
  const partialPending = setupBalancerAliases(partialRepo)
  assert.deepEqual(partialPending, seedKeys.slice(1))
  const partialWritten = JSON.parse(readFileSync(partialLocalPath, 'utf8')) as {
    env: Record<string, string>
    modelPicker: typeof customPicker
  }
  assert.equal(partialWritten.env[keptKey], 'user-override')
  assert.deepEqual(partialWritten.modelPicker, customPicker)
})

test('main logs seeded and check counts and stays silent when nothing is pending', t => {
  const dir = makeTempRepo(t)
  mockState.setRepoRoot(dir)
  mockState.logs = []

  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  // Not opted in -> silent.
  process.argv = ['node', 'seed-balancer-aliases.mts']
  main()
  assert.deepEqual(mockState.logs, [])

  // Opted in with --check -> logs "would be seeded" without writing.
  writeSharedSettings(dir, { env: { AI_BALANCER_ENABLED: '1' } })
  process.argv = ['node', 'seed-balancer-aliases.mts', '--check']
  main()
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!, /would be seeded/)

  // Opted in without --check -> logs "seeded" and writes file.
  mockState.logs = []
  process.argv = ['node', 'seed-balancer-aliases.mts']
  main()
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!, /seeded \d+ alias/)

  // Already seeded -> silent again.
  mockState.logs = []
  main()
  assert.deepEqual(mockState.logs, [])
})

test('CLI entrypoint executes main via node --import registerHooks', t => {
  const dir = makeTempRepo(t)
  const repoDir = path.join(dir, 'repo')
  writeSharedSettings(repoDir, { env: { AI_BALANCER_ENABLED: '1' } })

  const scriptPath = path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/seed-balancer-aliases.mts',
  )
  const pathsMockPath = path.join(dir, 'mock-paths.mjs')
  writeFileSync(
    pathsMockPath,
    `export const REPO_ROOT = ${JSON.stringify(repoDir)}\n`,
  )
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/seed-balancer-aliases.mts') && specifier === '../paths.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMockPath).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    ['--import', preloadPath, scriptPath, '--check'],
    { encoding: 'utf8' },
  )
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /would be seeded/)
  assert.equal(existsSync(repoSettingsLocalPath(repoDir)), false)
})
