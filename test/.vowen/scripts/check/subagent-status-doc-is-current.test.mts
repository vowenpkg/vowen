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
  debugs: Array<[string, string]>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-subagent-status-doc-'),
)
const MOCK_KEY = Symbol.for('vowen.test.subagentStatusDocIsCurrent')
const state: MockState = {
  debugs: [],
  errors: [],
  isMain: true,
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/subagent-status-doc-is-current.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:ssdoc-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:ssdoc-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ssdoc-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ssdoc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ssdoc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:ssdoc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.subagentStatusDocIsCurrent')].repoRoot`,
      }
    }
    if (url === 'mock:ssdoc-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.subagentStatusDocIsCurrent')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:ssdoc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.subagentStatusDocIsCurrent')]
          export function getScriptLogger() {
            return {
              error(msg) { s.errors.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:ssdoc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.subagentStatusDocIsCurrent')].isMain
          }
        `,
      }
    }
    if (url === 'mock:ssdoc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.subagentStatusDocIsCurrent')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { diffStatusSets, main, parseDocumentedStatuses } =
  await import('../../../../.vowen/scripts/check/subagent-status-doc-is-current.mts')

const DOC_PATH = path.join(
  tempRoot,
  'docs',
  'vowen',
  'agents.md',
  'agent-delegation.md',
)

const ORIGINAL_ARGV = [...process.argv]
const ORIGINAL_EXIT_CODE = process.exitCode

function writeDelegationDoc(content: string): void {
  mkdirSync(path.dirname(DOC_PATH), { recursive: true })
  writeFileSync(DOC_PATH, content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('subagent-status-doc-is-current', () => {
  afterEach(() => {
    rmSync(path.join(tempRoot, 'docs'), { recursive: true, force: true })
    state.debugs.length = 0
    state.errors.length = 0
    process.argv = [...ORIGINAL_ARGV]
    process.exitCode = ORIGINAL_EXIT_CODE
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
  })

  it('returns undefined from parseDocumentedStatuses when section is missing', () => {
    assert.equal(
      parseDocumentedStatuses('# Title\n\nNo section here.'),
      undefined,
    )
  })

  it('parses statuses up to next heading or EOF and ignores escalation verbs', () => {
    const doc = [
      '# Delegation',
      'Ignored `outside-status` before section.',
      '## Subagent return contract',
      '| `done` | `advance` |',
      '| `blocked` | `escalate` |',
      '| `done-with-concerns` | `redispatch` |',
      '| `needs-context` | `surface` |',
      '## Next section',
      'Ignored `after-section` token.',
    ].join('\n')

    const parsed = parseDocumentedStatuses(doc)
    assert.deepEqual(
      parsed,
      new Set(['done', 'blocked', 'done-with-concerns', 'needs-context']),
    )

    const eofDoc = [
      '## Subagent return contract',
      '| `done` | `advance` |',
      '| `extra-state` | `surface` |',
    ].join('\n')
    assert.deepEqual(
      parseDocumentedStatuses(eofDoc),
      new Set(['done', 'extra-state']),
    )
  })

  it('computes sorted missing and extra statuses in diffStatusSets', () => {
    const diff = diffStatusSets(new Set(['done', 'zebra', 'alpha']))
    assert.deepEqual(diff, {
      extra: ['alpha', 'zebra'],
      missing: ['blocked', 'done-with-concerns', 'needs-context'],
    })
  })

  it('fails open with exitCode 0 when delegation doc or section is absent', () => {
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.errors.length, 0)

    writeDelegationDoc('# Delegation\n\nNo contract heading.\n')
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.errors.length, 0)
  })

  it('succeeds and logs debug only when not --quiet', () => {
    writeDelegationDoc(
      [
        '## Subagent return contract',
        '| `blocked` | `escalate` |',
        '| `done` | `advance` |',
        '| `done-with-concerns` | `surface` |',
        '| `needs-context` | `redispatch` |',
      ].join('\n'),
    )

    process.argv = ['node', 'script.mts']
    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'Subagent status doc matches the SubagentStatus contract.',
      ],
    ])

    state.debugs.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.debugs.length, 0)
  })

  it('reports missing and extra statuses and sets exitCode 1', () => {
    writeDelegationDoc(
      [
        '## Subagent return contract',
        '| `done` | `advance` |',
        '| `phantom-state` | `escalate` |',
      ].join('\n'),
    )
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /missing from the doc table:/)
    assert.match(
      state.errors[0]!,
      /documented but not in the code union: phantom-state/,
    )

    state.errors.length = 0
    writeDelegationDoc(
      [
        '## Subagent return contract',
        '| `blocked` | `escalate` |',
        '| `done` | `advance` |',
        '| `done-with-concerns` | `surface` |',
        '| `needs-context` | `redispatch` |',
        '| `extra-only` | `surface` |',
      ].join('\n'),
    )
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 1)
    assert.doesNotMatch(state.errors[0]!, /missing from the doc table:/)
    assert.match(state.errors[0]!, /extra-only/)

    state.errors.length = 0
    writeDelegationDoc(
      ['## Subagent return contract', '| `done` | `advance` |'].join('\n'),
    )
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /missing from the doc table:/)
    assert.doesNotMatch(
      state.errors[0]!,
      /documented but not in the code union:/,
    )
  })
})
