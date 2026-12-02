import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  CODEX_PROJECT_DOC_MAX_BYTES,
  MANDATED_PROJECT_DOC_BYTES,
} from '../../../../../../.vowen/scripts/ai/client-limits.mts'

const TARGET_URL_SUFFIX =
  '/.vowen/scripts/check/agent/md/fits-the-project-doc-budget.mts'
const MOCK_KEY = Symbol.for('vowen.test.fitsProjectDocBudgetMocks')

interface BudgetMockState {
  errorMessages: string[]
  infoMessages: string[]
  isMain: boolean
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const mockState: BudgetMockState = {
  errorMessages: [],
  infoMessages: [],
  isMain: true,
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:budget-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fitsProjectDocBudgetMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:budget-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fitsProjectDocBudgetMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:budget-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fitsProjectDocBudgetMocks')]
          const logger = {
            info(msg) { state.infoMessages.push(msg) },
            log(msg) { state.infoMessages.push(msg) },
            warn(msg) { state.errorMessages.push(msg) },
            error(msg) { state.errorMessages.push(msg) },
            fail(msg) { state.errorMessages.push(msg) },
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === 'mock:budget-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fitsProjectDocBudgetMocks')]
          export let REPO_ROOT = ${JSON.stringify(os.tmpdir())}
          state.setRepoRoot = (dir) => { REPO_ROOT = dir }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith(TARGET_URL_SUFFIX)) {
      if (specifier === '../../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:budget-is-main' }
      }
      if (specifier === '../../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:budget-run-main' }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:budget-script-output' }
      }
      if (specifier === '../../../paths.mts') {
        return { shortCircuit: true, url: 'mock:budget-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const TARGET_MODULE_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/check/agent/md/fits-the-project-doc-budget.mts',
    import.meta.url,
  ),
)

const {
  CLAUDE_MD_BYTE_CEILING,
  PROJECT_DOC_PATHS,
  checkProjectDoc,
  claudeMdFitsTheProjectDocBudget,
  main,
  projectDocSize,
} = await import(TARGET_MODULE_PATH)

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-budget-test-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function resetLogs(): void {
  mockState.infoMessages = []
  mockState.errorMessages = []
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async t => {
  resetLogs()
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /project-doc budget/)
  assert.match(entry.meta.help, /--quiet/)
  const code = await entry.fn()
  assert.equal(code, 0)
  assert.equal(mockState.infoMessages.length, 1)
  assert.match(mockState.infoMessages[0]!, /no AGENTS\.md/)
})

test('exports expected project doc paths and ceiling constants', () => {
  assert.deepEqual(PROJECT_DOC_PATHS, [
    'AGENTS.md',
    path.join('template', 'base', 'universal', 'AGENTS.md'),
  ])
  assert.equal(CLAUDE_MD_BYTE_CEILING, MANDATED_PROJECT_DOC_BYTES)
})

test('projectDocSize and checkProjectDoc handle missing, passing, over-budget, and over-cap docs', t => {
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)

  assert.equal(projectDocSize('AGENTS.md', { repoRoot: dir }), undefined)
  assert.equal(checkProjectDoc('AGENTS.md', { repoRoot: dir }), undefined)

  // Also cover default repoRoot fallback when options are omitted.
  assert.equal(projectDocSize('AGENTS.md'), undefined)
  assert.equal(checkProjectDoc('AGENTS.md'), undefined)

  const docPath = path.join(dir, 'AGENTS.md')
  writeFileSync(docPath, 'x'.repeat(100))
  assert.equal(projectDocSize('AGENTS.md', { repoRoot: dir }), 100)
  const okResult = checkProjectDoc('AGENTS.md', { repoRoot: dir })
  assert.ok(okResult)
  assert.equal(okResult.passed, true)
  assert.match(okResult.message, /inside the .* budget/)

  const overBudgetSize = MANDATED_PROJECT_DOC_BYTES + 1
  writeFileSync(docPath, 'x'.repeat(overBudgetSize))
  const overBudget = checkProjectDoc('AGENTS.md', { repoRoot: dir })
  assert.ok(overBudget)
  assert.equal(overBudget.passed, false)
  assert.match(overBudget.message, /past the .* budget/)

  writeFileSync(docPath, 'x'.repeat(CODEX_PROJECT_DOC_MAX_BYTES))
  const overCap = checkProjectDoc('AGENTS.md', { repoRoot: dir })
  assert.ok(overCap)
  assert.equal(overCap.passed, false)
  assert.match(overCap.message, /at or past Codex's/)
})

test('claudeMdFitsTheProjectDocBudget checks all present docs and defaults when none exist', t => {
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)

  const emptyRes = claudeMdFitsTheProjectDocBudget()
  assert.equal(emptyRes.passed, true)
  assert.equal(emptyRes.results.length, 1)
  assert.equal(emptyRes.results[0]!.name, 'project doc is present')

  writeFileSync(path.join(dir, 'AGENTS.md'), 'small doc\n')
  const templateDir = path.join(dir, 'template', 'base', 'universal')
  mkdirSync(templateDir, { recursive: true })
  writeFileSync(path.join(templateDir, 'AGENTS.md'), 'small template doc\n')

  const bothPass = claudeMdFitsTheProjectDocBudget({ repoRoot: dir })
  assert.equal(bothPass.passed, true)
  assert.equal(bothPass.results.length, 2)

  writeFileSync(
    path.join(templateDir, 'AGENTS.md'),
    'x'.repeat(MANDATED_PROJECT_DOC_BYTES + 10),
  )
  const oneFails = claudeMdFitsTheProjectDocBudget({ repoRoot: dir })
  assert.equal(oneFails.passed, false)
  assert.equal(oneFails.results.length, 2)
  assert.equal(oneFails.results[0]!.passed, true)
  assert.equal(oneFails.results[1]!.passed, false)
})

test('main handles quiet and verbose output for passing and failing checks', async t => {
  const dir = makeTempDir(t)
  mockState.setRepoRoot(dir)
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  writeFileSync(path.join(dir, 'AGENTS.md'), 'hello\n')

  resetLogs()
  process.argv = ['node', 'script.mts']
  assert.equal(await main(), 0)
  assert.equal(mockState.infoMessages.length, 1)
  assert.match(mockState.infoMessages[0]!, /✓/)
  assert.equal(mockState.errorMessages.length, 0)

  resetLogs()
  process.argv = ['node', 'script.mts', '--quiet']
  assert.equal(await main(), 0)
  assert.equal(mockState.infoMessages.length, 0)
  assert.equal(mockState.errorMessages.length, 0)

  writeFileSync(
    path.join(dir, 'AGENTS.md'),
    'x'.repeat(CODEX_PROJECT_DOC_MAX_BYTES),
  )

  resetLogs()
  process.argv = ['node', 'script.mts']
  assert.equal(await main(), 1)
  assert.equal(mockState.infoMessages.length, 1)
  assert.match(mockState.infoMessages[0]!, /✗/)
  assert.equal(mockState.errorMessages.length, 0)

  resetLogs()
  process.argv = ['node', 'script.mts', '--quiet']
  assert.equal(await main(), 1)
  assert.equal(mockState.infoMessages.length, 0)
  assert.equal(mockState.errorMessages.length, 1)
  assert.match(mockState.errorMessages[0]!, /1 check\(s\) failed/)
})
