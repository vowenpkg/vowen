import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { parseSync } from 'rolldown/utils'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  errorMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.vowenActionsAreDependencyFree')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-actions-dep-free-'))

const state: MockState = {
  errorMessages: [],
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
  path.join(SCRIPTS_DIR, 'check/vowen-actions-are-dependency-free.mts'),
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

const MOCK_QUERY = '?vowen-actions-dep-free-mock=1'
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
          const s = globalThis[Symbol.for('vowen.test.vowenActionsAreDependencyFree')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vowenActionsAreDependencyFree')]
          const logger = {
            error: msg => s.errorMessages.push(String(msg)),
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
          const s = globalThis[Symbol.for('vowen.test.vowenActionsAreDependencyFree')]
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
  actionManifestProblems,
  actionPackageProblems,
  actionSourceProblems,
  checkVowenActionDependencies,
  main,
  moduleRequests,
} =
  await import('../../../../.vowen/scripts/check/vowen-actions-are-dependency-free.mts')

const originalExitCode = process.exitCode
const ACTION_BASE = path.join(
  'template',
  'base',
  'universal',
  '.github',
  'actions',
  'vowen',
)

function resetTempActions(): void {
  rmSync(path.join(tempRoot, 'template'), { recursive: true, force: true })
  mkdirSync(path.join(tempRoot, ACTION_BASE), { recursive: true })
  state.errorMessages.length = 0
  state.logMessages.length = 0
  process.exitCode = originalExitCode
}

resetTempActions()

afterEach(() => {
  resetTempActions()
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('vowen-actions-are-dependency-free', () => {
  it('moduleRequests collects static, re-export, dynamic, and require specifiers', () => {
    const code = `
      import a from 'pkg-import'
      export { b } from 'pkg-reexport'
      export const local = 1
      export * from 'pkg-export-all'
      async function load(name) {
        await import('pkg-dynamic')
        await import(name)
        require('pkg-require')
        require(name)
        otherCall('ignored')
        obj.require('ignored-member')
      }
    `
    const { program } = parseSync('action.mts', code)
    assert.deepEqual(moduleRequests(program), [
      'pkg-import',
      'pkg-reexport',
      'pkg-export-all',
      'pkg-dynamic',
      'pkg-require',
      '<non-literal require>',
    ])
    assert.deepEqual(moduleRequests(program, { includeDynamic: false }), [
      'pkg-import',
      'pkg-reexport',
      'pkg-export-all',
      'pkg-require',
      '<non-literal require>',
    ])
  })

  it('actionSourceProblems validates parse errors, builtins, relative/absolute paths, and external packages', () => {
    assert.deepEqual(actionSourceProblems('broken.mts', 'const = ;'), [
      'broken.mts: action source does not parse',
    ])

    assert.deepEqual(
      actionSourceProblems(
        'clean.mts',
        `
          import fs from 'node:fs'
          import path from 'path'
          import { helper } from './helper.mts'
          import { abs } from '/abs/mod.mts'
          export { fs, path, helper, abs }
        `,
      ),
      [],
    )

    assert.deepEqual(
      actionSourceProblems(
        'external.mts',
        `
          import _ from 'lodash'
          const dyn = require(modName)
          export { _, dyn }
        `,
      ),
      [
        'external.mts: external module "lodash" is not allowed',
        'external.mts: external module "<non-literal require>" is not allowed',
      ],
    )
  })

  it('actionManifestProblems handles invalid YAML, local vowen actions, external actions, and non-string uses', () => {
    assert.deepEqual(
      actionManifestProblems('action.yml', 'runs:\n  steps: [1, 2\n'),
      ['action.yml: action manifest is invalid YAML'],
    )

    assert.deepEqual(actionManifestProblems('empty.yml', ''), [])

    assert.deepEqual(
      actionManifestProblems(
        'ok.yml',
        `
name: local-only
runs:
  using: composite
  steps:
    - uses: ./.github/actions/vowen/setup
    - uses: 42
    - run: echo hi
`,
      ),
      [],
    )

    assert.deepEqual(
      actionManifestProblems(
        'bad.yml',
        `
name: external
runs:
  using: composite
  steps:
    - uses: actions/checkout@v4
`,
      ),
      ['bad.yml: external action "actions/checkout@v4" is not allowed'],
    )
  })

  it('actionPackageProblems validates JSON and dependency sections', () => {
    assert.deepEqual(actionPackageProblems('package.json', '{invalid'), [
      'package.json: action package manifest is not valid JSON',
    ])

    assert.deepEqual(
      actionPackageProblems(
        'package.json',
        JSON.stringify({
          name: 'vowen-action',
          dependencies: {},
          optionalDependencies: null,
          peerDependencies: {},
        }),
      ),
      [],
    )

    assert.deepEqual(
      actionPackageProblems(
        'package.json',
        JSON.stringify({
          dependencies: { chalk: '^5.0.0' },
          optionalDependencies: { fsevents: '^2.0.0' },
          peerDependencies: { typescript: '^5.0.0' },
        }),
      ),
      [
        'package.json: dependencies must be empty for a dependency-free action',
        'package.json: optionalDependencies must be empty for a dependency-free action',
        'package.json: peerDependencies must be empty for a dependency-free action',
      ],
    )
  })

  it('checkVowenActionDependencies recursively checks action.yml, action.yaml, package.json, and JS/TS sources', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-actions-tree-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const actionDir = path.join(dir, ACTION_BASE, 'sample')
    const subDir = path.join(actionDir, 'lib')
    mkdirSync(subDir, { recursive: true })

    writeFileSync(
      path.join(actionDir, 'action.yml'),
      'runs:\n  steps:\n    - uses: actions/setup-node@v4\n',
    )
    writeFileSync(
      path.join(actionDir, 'action.yaml'),
      'runs:\n  steps:\n    - uses: ./.github/actions/vowen/ok\n',
    )
    writeFileSync(
      path.join(actionDir, 'package.json'),
      JSON.stringify({ dependencies: { zod: '3.0.0' } }),
    )
    writeFileSync(path.join(subDir, 'index.mts'), "import 'express'\n")
    writeFileSync(path.join(subDir, 'README.md'), 'ignored prose file\n')

    const findings = checkVowenActionDependencies(dir)
    assert.deepEqual(findings.toSorted(), [
      `${ACTION_BASE}/sample/action.yml: external action "actions/setup-node@v4" is not allowed`,
      `${ACTION_BASE}/sample/lib/index.mts: external module "express" is not allowed`,
      `${ACTION_BASE}/sample/package.json: dependencies must be empty for a dependency-free action`,
    ])
  })

  it('registers SCRIPT_META with runMain on main module entry', () => {
    assert.equal(state.runMainCalls.length, 1)
    const call = state.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /Vowen action templates/)
    assert.match(call.meta.help, /vowen-actions-are-dependency-free\.mts/)
  })

  it('main logs success when all actions in REPO_ROOT are dependency-free', () => {
    const actionDir = path.join(tempRoot, ACTION_BASE, 'clean')
    mkdirSync(actionDir, { recursive: true })
    writeFileSync(
      path.join(actionDir, 'action.yml'),
      'runs:\n  steps:\n    - uses: ./.github/actions/vowen/other\n',
    )
    writeFileSync(path.join(actionDir, 'package.json'), '{}')
    writeFileSync(
      path.join(actionDir, 'run.mjs'),
      "import fs from 'node:fs'\nexport { fs }\n",
    )

    main()

    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.errorMessages.length, 0)
    assert.deepEqual(state.logMessages, [
      'Vowen actions use only local actions and Node.js built-ins.',
    ])
  })

  it('main logs errors and sets exitCode 1 when findings exist', () => {
    const actionDir = path.join(tempRoot, ACTION_BASE, 'bad')
    mkdirSync(actionDir, { recursive: true })
    writeFileSync(path.join(actionDir, 'index.cjs'), "require('chalk')\n")

    state.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, 1)
    assert.equal(state.logMessages.length, 0)
    assert.deepEqual(state.errorMessages, [
      `${ACTION_BASE}/bad/index.cjs: external module "chalk" is not allowed`,
    ])
  })
})
