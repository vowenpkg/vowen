import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  errorMessages: string[]
  failMessages: string[]
  groupCalls: number
  groupEndCalls: number
  lintRuleTestDirs: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<void>; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.vowenArtifactsAreComplete')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-artifacts-complete-'),
)

const state: MockState = {
  errorMessages: [],
  failMessages: [],
  groupCalls: 0,
  groupEndCalls: 0,
  lintRuleTestDirs: [
    path.join(tempRoot, 'test', 'vowen', 'unit', 'oxlint-plugin', 'vowen'),
    path.join(tempRoot, 'test', 'repo', 'unit', 'lint-rules'),
  ],
  logMessages: [],
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/vowen-artifacts-are-complete.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?vowen-artifacts-complete-mock=1'
const MOCKED_URLS = new Set([
  PATHS_URL,
  SCRIPT_OUTPUT_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vowenArtifactsAreComplete')]
          export const REPO_ROOT = s.repoRoot
          export const LINT_RULE_TEST_DIRS = s.lintRuleTestDirs
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vowenArtifactsAreComplete')]
          const logger = {
            error: msg => s.errorMessages.push(String(msg)),
            fail: msg => s.failMessages.push(String(msg)),
            group: () => { s.groupCalls += 1 },
            groupEnd: () => { s.groupEndCalls += 1 },
            log: msg => s.logMessages.push(String(msg)),
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vowenArtifactsAreComplete')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  ARTIFACT_KINDS,
  artifactNames,
  artifactRoot,
  describeGap,
  findArtifactGaps,
  gapKey,
  hasTest,
  main,
  ownsVowenArtifacts,
} =
  await import('../../../../.vowen/scripts/check/vowen-artifacts-are-complete.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode
const HOOK_KIND = ARTIFACT_KINDS[0]!
const RULE_KIND = ARTIFACT_KINDS[1]!
const LONG_DOC = 'A'.repeat(120)

function createCompleteHook(
  repoRoot: string,
  name: string,
  options: { entryFile?: string; readme?: string } = {},
): void {
  const hookDir = path.join(
    repoRoot,
    'template',
    'base',
    'universal',
    HOOK_KIND.dir,
    name,
  )
  mkdirSync(hookDir, { recursive: true })
  writeFileSync(
    path.join(hookDir, options.entryFile ?? 'index.mts'),
    'export {}\n',
  )
  writeFileSync(path.join(hookDir, 'package.json'), '{}')
  writeFileSync(path.join(hookDir, 'tsconfig.json'), '{}')
  if (options.readme !== undefined) {
    writeFileSync(path.join(hookDir, 'README.md'), options.readme)
  } else {
    writeFileSync(path.join(hookDir, 'README.md'), LONG_DOC)
  }
  const testDir = path.join(repoRoot, HOOK_KIND.testDirs[0]!)
  mkdirSync(testDir, { recursive: true })
  writeFileSync(path.join(testDir, `${name}.test.mts`), 'export {}\n')
}

function resetState(): void {
  rmSync(path.join(tempRoot, 'template'), { recursive: true, force: true })
  rmSync(path.join(tempRoot, 'test'), { recursive: true, force: true })
  state.errorMessages.length = 0
  state.failMessages.length = 0
  state.groupCalls = 0
  state.groupEndCalls = 0
  state.logMessages.length = 0
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
}

afterEach(() => {
  resetState()
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('vowen-artifacts-are-complete', () => {
  it('gapKey and describeGap format artifact gaps cleanly', () => {
    assert.equal(gapKey({ kind: 'hook', name: 'my-hook' }), 'hook:my-hook')
    assert.equal(
      describeGap({
        kind: 'hook',
        name: 'alpha',
        missingFiles: ['README.md', 'package.json'],
        missingTest: true,
      }),
      'hook alpha: missing README.md, package.json; no test',
    )
    assert.equal(
      describeGap({
        kind: 'lint rule',
        name: 'beta',
        missingFiles: [],
        missingTest: true,
      }),
      'lint rule beta: no test',
    )
    assert.equal(
      describeGap({
        kind: 'hook',
        name: 'gamma',
        missingFiles: ['tsconfig.json'],
        missingTest: false,
      }),
      'hook gamma: missing tsconfig.json',
    )
  })

  it('artifactRoot and ownsVowenArtifacts distinguish vowen vs member repos', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-artifacts-root-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(ownsVowenArtifacts(dir), false)
    assert.equal(artifactRoot(dir, HOOK_KIND), path.join(dir, HOOK_KIND.dir))
    assert.deepEqual(findArtifactGaps(dir), [])

    const templatedHookDir = path.join(
      dir,
      'template',
      'base',
      'universal',
      HOOK_KIND.dir,
    )
    mkdirSync(templatedHookDir, { recursive: true })
    assert.equal(ownsVowenArtifacts(dir), true)
    assert.equal(artifactRoot(dir, HOOK_KIND), templatedHookDir)
  })

  it('artifactNames handles missing roots, underscore libs, files, node_modules-only dirs, and sorting', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-artifacts-names-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(artifactNames(dir, HOOK_KIND), [])

    const root = path.join(dir, 'template', 'base', 'universal', HOOK_KIND.dir)
    mkdirSync(path.join(root, '_shared'), { recursive: true })
    mkdirSync(path.join(root, 'stale-nm', 'node_modules'), { recursive: true })
    mkdirSync(path.join(root, 'zeta'), { recursive: true })
    writeFileSync(path.join(root, 'zeta', 'index.mts'), '')
    mkdirSync(path.join(root, 'alpha', 'node_modules'), { recursive: true })
    writeFileSync(path.join(root, 'alpha', 'index.mts'), '')
    writeFileSync(path.join(root, 'README.md'), 'not a dir')

    assert.deepEqual(artifactNames(dir, HOOK_KIND), ['alpha', 'zeta'])
  })

  it('hasTest recognizes flat and nested index test files across configured testDirs', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-artifacts-hastest-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(hasTest(dir, RULE_KIND, 'rule-a'), false)

    const flatDir = path.join(dir, RULE_KIND.testDirs[0]!)
    mkdirSync(flatDir, { recursive: true })
    writeFileSync(path.join(flatDir, 'rule-a.test.mts'), '')
    assert.equal(hasTest(dir, RULE_KIND, 'rule-a'), true)

    const nestedDir = path.join(dir, RULE_KIND.testDirs[1]!, 'rule-b')
    mkdirSync(nestedDir, { recursive: true })
    writeFileSync(path.join(nestedDir, 'index.test.mts'), '')
    assert.equal(hasTest(dir, RULE_KIND, 'rule-b'), true)
  })

  it('findArtifactGaps validates complete hooks (including install.mts and short READMEs) and incomplete hooks/rules', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-artifacts-gaps-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    createCompleteHook(dir, 'ok-index')
    createCompleteHook(dir, 'ok-install-short-readme', {
      entryFile: 'install.mts',
      readme: 'short doc',
    })

    const brokenHookDir = path.join(
      dir,
      'template',
      'base',
      'universal',
      HOOK_KIND.dir,
      'broken-hook',
    )
    mkdirSync(brokenHookDir, { recursive: true })
    writeFileSync(path.join(brokenHookDir, 'extra.txt'), '')

    const okRuleDir = path.join(
      dir,
      'template',
      'base',
      'universal',
      RULE_KIND.dir,
      'good-rule',
    )
    mkdirSync(okRuleDir, { recursive: true })
    writeFileSync(path.join(okRuleDir, 'index.mts'), 'export default {}\n')
    const okRuleTestDir = path.join(dir, RULE_KIND.testDirs[0]!)
    mkdirSync(okRuleTestDir, { recursive: true })
    writeFileSync(path.join(okRuleTestDir, 'good-rule.test.mts'), '')

    const brokenRuleDir = path.join(
      dir,
      'template',
      'base',
      'universal',
      RULE_KIND.dir,
      'bad-rule',
    )
    mkdirSync(brokenRuleDir, { recursive: true })
    writeFileSync(path.join(brokenRuleDir, 'notes.md'), '')

    const gaps = findArtifactGaps(dir)
    assert.deepEqual(gaps, [
      {
        kind: 'hook',
        name: 'broken-hook',
        missingFiles: [
          'index.mts or install.mts',
          'README.md',
          'package.json',
          'tsconfig.json',
        ],
        missingTest: true,
      },
      {
        kind: 'lint rule',
        name: 'bad-rule',
        missingFiles: ['index.mts'],
        missingTest: true,
      },
    ])
  })

  it('registers SCRIPT_META with runMain on main module entry', () => {
    assert.equal(state.runMainCalls.length, 1)
    const call = state.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /vowen hook and lint rule/)
    assert.match(call.meta.help, /--quiet/)
  })

  it('main logs ok when all artifacts in REPO_ROOT are complete and not quiet', async () => {
    createCompleteHook(tempRoot, 'healthy-hook')
    process.argv = ['node', 'vowen-artifacts-are-complete.mts']

    await main()

    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.failMessages.length, 0)
    assert.equal(state.groupCalls, 0)
    assert.deepEqual(state.logMessages, [
      '[vowen-artifacts-are-complete] ok - every artifact ships its parts and a test.',
    ])
  })

  it('main stays silent when clean and --quiet is passed', async () => {
    mkdirSync(path.join(tempRoot, 'template', 'base', 'universal'), {
      recursive: true,
    })
    process.argv = ['node', 'vowen-artifacts-are-complete.mts', '--quiet']

    await main()

    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.logMessages.length, 0)
    assert.equal(state.failMessages.length, 0)
  })

  it('main reports grouped errors and sets exitCode 1 when gaps exist', async () => {
    const brokenHookDir = path.join(
      tempRoot,
      'template',
      'base',
      'universal',
      HOOK_KIND.dir,
      'missing-all',
    )
    mkdirSync(brokenHookDir, { recursive: true })
    writeFileSync(path.join(brokenHookDir, 'placeholder.txt'), '')
    process.argv = ['node', 'vowen-artifacts-are-complete.mts']

    await state.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, 1)
    assert.equal(state.logMessages.length, 0)
    assert.equal(state.groupCalls, 1)
    assert.equal(state.groupEndCalls, 1)
    assert.deepEqual(state.failMessages, [
      '[vowen-artifacts-are-complete] 1 artifact(s) are missing a part or a test.',
    ])
    assert.equal(state.errorMessages.length, 2)
    assert.match(state.errorMessages[0]!, /^hook missing-all: missing/)
    assert.match(state.errorMessages[1]!, /^Fix: add the missing part\(s\)/)
  })
})
