import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SkillDelegationsMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  isMain: boolean
  loggerCalls: Array<{ level: string; message?: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/skill-delegations-resolve.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.skillDelegationsResolve.mocks')

const state: SkillDelegationsMockState = {
  debugCalls: [],
  isMain: true,
  loggerCalls: [],
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.skillDelegationsResolve.mocks')]
export let REPO_ROOT = state.repoRoot
state.setRepoRoot = value => { REPO_ROOT = value }
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.skillDelegationsResolve.mocks')]
export function getScriptLogger() {
  return {
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.skillDelegationsResolve.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.skillDelegationsResolve.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.skillDelegationsResolve.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { commandFiles, existingSkillNames, extractSkillDelegations, main } =
  await import('../../../../.vowen/scripts/check/skill-delegations-resolve.mts')

const savedExitCode = process.exitCode

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

afterEach(() => {
  state.debugCalls = []
  state.loggerCalls = []
  process.exitCode = savedExitCode
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-skill-delegations-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('skill-delegations-resolve', () => {
  it('extracts quoted skill delegations in first-seen order without duplicates', () => {
    const prose = [
      'Run the security scan first.',
      'Run the `alpha-skill` skill, then invoke the "beta-skill" skill.',
      "Also invokes the 'gamma-skill' skill and using the `alpha-skill` skill.",
      'Finally continue via the `delta-2` skill.',
    ].join('\n')

    assert.deepEqual(extractSkillDelegations(prose), [
      'alpha-skill',
      'beta-skill',
      'gamma-skill',
      'delta-2',
    ])
  })

  it('collects skills from vowen and repo tiers only when SKILL.md exists', t => {
    const emptyRoot = makeTempDir(t)
    assert.deepEqual([...existingSkillNames(emptyRoot)], [])

    const root = makeTempDir(t)
    writeFile(path.join(root, '.claude/skills/vowen/vowen-a/SKILL.md'), '# a')
    mkdirSync(path.join(root, '.claude/skills/vowen/missing-md'), {
      recursive: true,
    })
    writeFile(path.join(root, '.claude/skills/repo/repo-b/SKILL.md'), '# b')

    assert.deepEqual([...existingSkillNames(root)].toSorted(), [
      'repo-b',
      'vowen-a',
    ])
  })

  it('recursively discovers .md command files under .claude/commands', t => {
    const emptyRoot = makeTempDir(t)
    assert.deepEqual(commandFiles(emptyRoot), [])

    const root = makeTempDir(t)
    const topMd = path.join(root, '.claude/commands/top.md')
    const nestedMd = path.join(root, '.claude/commands/group/sub.md')
    writeFile(topMd, '# top')
    writeFile(nestedMd, '# sub')
    writeFile(path.join(root, '.claude/commands/ignore.txt'), 'skip')

    assert.deepEqual(
      commandFiles(root).toSorted(),
      [nestedMd, topMd].toSorted(),
    )
  })

  it('wires runMain and logs debug message when every delegation resolves', async t => {
    const root = makeTempDir(t)
    writeFile(path.join(root, '.claude/skills/vowen/known/SKILL.md'), '# ok')
    writeFile(
      path.join(root, '.claude/commands/cmd.md'),
      'Run the `known` skill.',
    )
    state.setRepoRoot!(root)

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    await state.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, savedExitCode)
    assert.deepEqual(state.loggerCalls, [])
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespaces, 'vowen:check')
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /every command→skill delegation resolves/,
    )
  })

  it('logs findings and sets process.exitCode = 1 when a delegation target is missing', async t => {
    const root = makeTempDir(t)
    writeFile(path.join(root, '.claude/skills/vowen/real/SKILL.md'), '# real')
    writeFile(
      path.join(root, '.claude/commands/broken.md'),
      'Run the `real` skill and then invoke the `ghost` skill.',
    )
    state.setRepoRoot!(root)

    await main()

    assert.equal(process.exitCode, 1)
    assert.deepEqual(state.debugCalls, [])
    assert.equal(state.loggerCalls.length, 2)
    assert.equal(state.loggerCalls[0]!.level, 'error')
    assert.match(
      state.loggerCalls[0]!.message ?? '',
      /skill-delegations-resolve: 1 finding\(s\):/,
    )
    assert.equal(state.loggerCalls[1]!.level, 'error')
    assert.match(
      state.loggerCalls[1]!.message ?? '',
      /\.claude\/commands\/broken\.md delegates to the `ghost` skill/,
    )
  })
})
