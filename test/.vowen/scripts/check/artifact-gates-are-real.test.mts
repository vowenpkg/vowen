import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

interface GateGroup {
  readonly dir: string
  readonly gates: readonly string[]
}

interface MockState {
  fails: string[]
  groups: readonly GateGroup[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  setGroups?: ((groups: readonly GateGroup[]) => void) | undefined
  setRepoRoot?: ((root: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.artifactGatesAreReal')

const state: MockState = {
  fails: [],
  groups: [],
  isMain: true,
  logs: [],
  repoRoot: '',
  runMainCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const hooks = registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes(
        '/.vowen/scripts/check/artifact-gates-are-real.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:artifact-gates-paths' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/artifact-gates.mts'
      ) {
        return { shortCircuit: true, url: 'mock:artifact-gates-table' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:artifact-gates-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:artifact-gates-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:artifact-gates-run-main' }
      }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === 'mock:artifact-gates-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.artifactGatesAreReal')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:artifact-gates-table') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.artifactGatesAreReal')]
          export let ARTIFACT_GATE_GROUPS = s.groups
          s.setGroups = value => { ARTIFACT_GATE_GROUPS = value }
        `,
      }
    }
    if (url === 'mock:artifact-gates-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.artifactGatesAreReal')]
          export function getScriptLogger() {
            return {
              log: msg => s.logs.push(msg),
              fail: msg => s.fails.push(msg),
              info: msg => s.logs.push(msg),
              warn: msg => s.fails.push(msg),
              error: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:artifact-gates-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.artifactGatesAreReal')].isMain
          }
        `,
      }
    }
    if (url === 'mock:artifact-gates-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function runMain(fn, meta) {
            globalThis[Symbol.for('vowen.test.artifactGatesAreReal')].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const mod =
  await import('../../../../.vowen/scripts/check/artifact-gates-are-real.mts')
const { danglingGates, main, uncoveredKinds } = mod

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/artifact-gates-are-real.mts',
    import.meta.url,
  ),
)

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'artifact-gates-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeCheck(repoRoot: string, name: string): void {
  const dir = path.join(repoRoot, '.vowen', 'scripts', 'check')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, `${name}.mts`), '// check\n')
}

test('danglingGates detects missing check scripts and deduplicates sorted names', t => {
  const repoRoot = createTempRepo(t)
  writeCheck(repoRoot, 'real-gate')

  assert.deepEqual(danglingGates(repoRoot, [{ gates: ['real-gate'] }]), [])

  const missing = danglingGates(repoRoot, [
    { gates: ['z-missing', 'real-gate', 'a-missing'] },
    { gates: ['z-missing', 'b-missing'] },
  ])
  assert.deepEqual(missing, ['a-missing', 'b-missing', 'z-missing'])
})

test('uncoveredKinds scans template base when present and repoRoot fallback otherwise', t => {
  const rootWithoutTemplate = createTempRepo(t)
  mkdirSync(path.join(rootWithoutTemplate, '.claude/agents/vowen'), {
    recursive: true,
  })
  mkdirSync(path.join(rootWithoutTemplate, '.claude/agents/uncovered-b'), {
    recursive: true,
  })
  mkdirSync(path.join(rootWithoutTemplate, '.claude/hooks/_shared'), {
    recursive: true,
  })
  mkdirSync(path.join(rootWithoutTemplate, '.claude/hooks/custom-a'), {
    recursive: true,
  })
  writeFileSync(
    path.join(rootWithoutTemplate, '.claude/agents/not-a-dir.md'),
    'file',
  )
  // Regular file at a parent kind path forces readdirSync to throw ENOTDIR.
  writeFileSync(path.join(rootWithoutTemplate, '.claude/rules'), 'not-a-dir')

  assert.deepEqual(
    uncoveredKinds(rootWithoutTemplate, [{ dir: '.claude/agents/vowen' }]),
    ['.claude/agents/uncovered-b', '.claude/hooks/custom-a'],
  )

  const rootWithTemplate = createTempRepo(t)
  const templateBase = path.join(
    rootWithTemplate,
    'template',
    'base',
    'universal',
  )
  mkdirSync(path.join(templateBase, '.claude/skills/vowen'), {
    recursive: true,
  })
  mkdirSync(path.join(templateBase, '.claude/rules/vowen'), {
    recursive: true,
  })
  mkdirSync(path.join(rootWithTemplate, '.claude/skills/ignored-at-root'), {
    recursive: true,
  })

  assert.deepEqual(
    uncoveredKinds(rootWithTemplate, [{ dir: '.claude/skills/vowen' }]),
    ['.claude/rules/vowen'],
  )
})

test('main reports success loudly, suppresses output with --quiet, and fails on dangling or uncovered entries', t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  assert.equal(state.runMainCalls.length, 1)

  const passingRoot = createTempRepo(t)
  writeCheck(passingRoot, 'gate-one')
  writeCheck(passingRoot, 'gate-two')
  mkdirSync(path.join(passingRoot, '.claude/skills/vowen'), {
    recursive: true,
  })

  state.setRepoRoot!(passingRoot)
  state.setGroups!([
    { dir: '.claude/skills/vowen', gates: ['gate-one', 'gate-two'] },
  ])
  state.logs = []
  state.fails = []
  process.exitCode = undefined
  state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, 0)
  assert.deepEqual(state.logs, [
    'artifact-gates-are-real: 1 artifact kind(s) map to 2 existing gate(s).',
  ])
  assert.deepEqual(state.fails, [])

  // Quiet pass in isolated child process
  const hookDir = createTempRepo(t)
  const hookPath = path.join(hookDir, 'quiet-hook.mjs')
  writeFileSync(
    hookPath,
    `
      import { registerHooks } from 'node:module'
      registerHooks({
        resolve(specifier, ctx, nextResolve) {
          if (ctx.parentURL?.includes('/.vowen/scripts/check/artifact-gates-are-real.mts')) {
            if (specifier === '../paths.mts') return { shortCircuit: true, url: 'mock:q-paths' }
            if (specifier === '../../../packages/ai/catalog/hooks/vowen/_shared/artifact-gates.mts') {
              return { shortCircuit: true, url: 'mock:q-table' }
            }
          }
          return nextResolve(specifier, ctx)
        },
        load(url, ctx, nextLoad) {
          if (url === 'mock:q-paths') {
            return { format: 'module', shortCircuit: true, source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(passingRoot)}) }
          }
          if (url === 'mock:q-table') {
            return { format: 'module', shortCircuit: true, source: 'export const ARTIFACT_GATE_GROUPS = [{ dir: ".claude/skills/vowen", gates: ["gate-one", "gate-two"] }]' }
          }
          return nextLoad(url, ctx)
        },
      })
    `,
  )
  const quietRun = spawnSync(
    process.execPath,
    ['--import', hookPath, SCRIPT_PATH, '--quiet'],
    { encoding: 'utf8' },
  )
  assert.equal(quietRun.status, 0)
  assert.equal(quietRun.stdout, '')

  // Fail: only dangling gates
  const danglingRoot = createTempRepo(t)
  mkdirSync(path.join(danglingRoot, '.claude/skills/vowen'), {
    recursive: true,
  })
  state.setRepoRoot!(danglingRoot)
  state.setGroups!([{ dir: '.claude/skills/vowen', gates: ['missing-gate'] }])
  state.fails = []
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.fails.length, 1)
  assert.match(state.fails[0]!, /missing-gate/)

  // Fail: only uncovered kinds
  const uncoveredRoot = createTempRepo(t)
  writeCheck(uncoveredRoot, 'gate-one')
  mkdirSync(path.join(uncoveredRoot, '.claude/skills/vowen'), {
    recursive: true,
  })
  mkdirSync(path.join(uncoveredRoot, '.claude/rules/unlisted'), {
    recursive: true,
  })
  state.setRepoRoot!(uncoveredRoot)
  state.setGroups!([{ dir: '.claude/skills/vowen', gates: ['gate-one'] }])
  state.fails = []
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(state.fails.length, 1)
  assert.match(state.fails[0]!, /\.claude\/rules\/unlisted/)
})
