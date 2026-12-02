import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface DeclaredOnceMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.externalToolsAreDeclaredOnce')
const state: DeclaredOnceMockState = {
  debugs: [],
  errors: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/external-tools-are-declared-once.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:declared-once-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:declared-once-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:declared-once-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:declared-once-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:declared-once-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:declared-once-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreDeclaredOnce')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:declared-once-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreDeclaredOnce')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              error: msg => s.errors.push(msg),
              warn: () => {},
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:declared-once-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreDeclaredOnce')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:declared-once-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.externalToolsAreDeclaredOnce')].isMain
          }
        `,
      }
    }
    if (url === 'mock:declared-once-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreDeclaredOnce')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  DUPLICATED_TOOLS,
  REGISTRY_PATHS,
  findDuplicateTools,
  main,
  readRegistry,
} =
  await import('../../../../.vowen/scripts/check/external-tools-are-declared-once.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-declared-once-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
}

describe('external-tools-are-declared-once', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.fails = []
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('readRegistry returns tools map or empty object when missing, malformed, or lacking tools', t => {
    const repoRoot = makeTempDir(t)

    assert.deepEqual(readRegistry(repoRoot, REGISTRY_PATHS[0]!), {})

    writeJson(path.join(repoRoot, '.config/repo/external-tools.json'), {
      tools: { foo: { version: '1.0.0' } },
    })
    assert.deepEqual(
      readRegistry(repoRoot, '.config/repo/external-tools.json'),
      {
        foo: { version: '1.0.0' },
      },
    )

    writeJson(path.join(repoRoot, 'empty-tools.json'), { description: 'none' })
    assert.deepEqual(readRegistry(repoRoot, 'empty-tools.json'), {})

    const badPath = path.join(repoRoot, 'bad.json')
    writeFileSync(badPath, '{not json', 'utf8')
    assert.deepEqual(readRegistry(repoRoot, 'bad.json'), {})
  })

  it('findDuplicateTools flags unlisted duplicates and drifted allowed duplicates while tolerating matching ones', () => {
    const registries = [
      {
        path: '.config/repo/external-tools.json',
        tools: {
          onlyRepo: { version: '1.0.0' },
          unlistedDup: { version: '1.0.0' },
          identicalAllowed: { b: 2, a: 1 },
          driftedAllowed: { version: '1.0.0' },
        },
      },
      {
        path: '.vowen/scripts/setup/external-tools.json',
        tools: {
          onlyVowen: { version: '2.0.0' },
          unlistedDup: { version: '1.0.0' },
          identicalAllowed: { a: 1, b: 2 },
          driftedAllowed: { version: '2.0.0' },
        },
      },
    ]

    const findings = findDuplicateTools(registries, [
      'identicalAllowed',
      'driftedAllowed',
    ])

    assert.deepEqual(findings, [
      {
        files: [
          '.config/repo/external-tools.json',
          '.vowen/scripts/setup/external-tools.json',
        ],
        kind: 'unlisted',
        tool: 'unlistedDup',
      },
      {
        files: [
          '.config/repo/external-tools.json',
          '.vowen/scripts/setup/external-tools.json',
        ],
        kind: 'drifted',
        tool: 'driftedAllowed',
      },
    ])
  })

  it('main() registers with runMain and handles clean, --quiet, unlisted duplicate, and drifted duplicate runs', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const cleanRoot = makeTempDir(t)
    writeJson(path.join(cleanRoot, REGISTRY_PATHS[0]!), {
      tools: { repoTool: { version: '1.0.0' } },
    })
    writeJson(path.join(cleanRoot, REGISTRY_PATHS[1]!), {
      tools: { vowenTool: { version: '2.0.0' } },
    })
    state.setRepoRoot!(cleanRoot)
    process.argv = ['node', 'external-tools-are-declared-once.mts']
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.fails, [])
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
    assert.match(state.debugs[0]![1], /every tool is declared once/)

    state.debugs = []
    process.argv = ['node', 'external-tools-are-declared-once.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
    assert.deepEqual(state.fails, [])

    const dupRoot = makeTempDir(t)
    writeJson(path.join(dupRoot, REGISTRY_PATHS[0]!), {
      tools: { sharedTool: { version: '1.0.0' } },
    })
    writeJson(path.join(dupRoot, REGISTRY_PATHS[1]!), {
      tools: { sharedTool: { version: '2.0.0' } },
    })
    state.setRepoRoot!(dupRoot)
    process.argv = ['node', 'external-tools-are-declared-once.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /declared in more than one registry/)
    assert.ok(
      state.errors.some(line => line.includes('sharedTool — declared in')),
    )
    assert.ok(
      state.errors.some(line => line.includes('A per-repo registry is fine')),
    )

    state.fails = []
    state.errors = []
    process.exitCode = undefined
    const mutableAllowed = DUPLICATED_TOOLS as string[]
    mutableAllowed.push('sharedTool')
    try {
      main()
    } finally {
      mutableAllowed.length = 0
    }
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 1)
    assert.ok(state.errors.some(line => line.includes('copies DRIFTED')))
  })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})
