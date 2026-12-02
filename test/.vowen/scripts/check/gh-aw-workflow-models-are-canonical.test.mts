import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { KNOWN_MODELS } from '../../../../.vowen/scripts/lib/known-models.mts'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface GitSyncResultLike {
  status: number | null
  stdout: Buffer | string
}

interface MockState {
  gitSyncImpl: (args: readonly string[], options: unknown) => GitSyncResultLike
  logs: LogEntry[]
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.ghAwWorkflowModels')
const mockState: MockState = {
  gitSyncImpl: () => ({ status: 0, stdout: '' }),
  logs: [],
  runMainCalls: [],
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/gh-aw-workflow-models-are-canonical.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:gh-aw-git-exec' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:gh-aw-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:gh-aw-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:gh-aw-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:gh-aw-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAwWorkflowModels')]
          export function gitSync(args, options) {
            return state.gitSyncImpl(args, options)
          }
        `,
      }
    }
    if (url === 'mock:gh-aw-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAwWorkflowModels')]
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:gh-aw-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:gh-aw-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ghAwWorkflowModels')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { declaredModel, frontmatterOf, listAgenticMarkdown, main } =
  await import('../../../../.vowen/scripts/check/gh-aw-workflow-models-are-canonical.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

beforeEach(() => {
  mockState.logs = []
  mockState.gitSyncImpl = () => ({ status: 0, stdout: '' })
})

describe('gh-aw-workflow-models-are-canonical', () => {
  it('frontmatterOf extracts YAML frontmatter or returns empty string when absent', () => {
    assert.equal(
      frontmatterOf('---\nengine:\n  model: claude-sonnet-4-6\n---\n# Body\n'),
      '\nengine:\n  model: claude-sonnet-4-6\n',
    )
    assert.equal(frontmatterOf('---\n---\nbody'), '\n')
    assert.equal(frontmatterOf('# Just markdown\nNo frontmatter'), '')
    assert.equal(frontmatterOf('---\nunclosed'), '')
  })

  it('declaredModel matches only an explicit model key and ignores sibling keys', () => {
    assert.equal(
      declaredModel('engine:\n  id: claude\n  model: claude-sonnet-4-6\n'),
      'claude-sonnet-4-6',
    )
    assert.equal(declaredModel('model: gpt-5\n'), 'gpt-5')
    assert.equal(declaredModel('base_model: claude-sonnet-4-6\n'), undefined)
    assert.equal(declaredModel('engine:\n  id: claude\n'), undefined)
  })

  it('listAgenticMarkdown parses string and Buffer git ls-files output and handles errors', () => {
    let seenArgs: readonly string[] = []
    mockState.gitSyncImpl = args => {
      seenArgs = args
      return {
        status: 0,
        stdout: ' .github/workflows/a.md \n\n.github/workflows/b.md\r\n',
      }
    }
    assert.deepEqual(listAgenticMarkdown(), [
      '.github/workflows/a.md',
      '.github/workflows/b.md',
    ])
    assert.deepEqual(seenArgs, ['ls-files', '*.github/workflows/*.md'])

    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: Buffer.from('.github/workflows/c.md\n', 'utf8'),
    })
    assert.deepEqual(listAgenticMarkdown(), ['.github/workflows/c.md'])

    mockState.gitSyncImpl = () => ({ status: 1, stdout: 'ignored' })
    assert.deepEqual(listAgenticMarkdown(), [])

    mockState.gitSyncImpl = () => {
      throw new Error('git unavailable')
    }
    assert.deepEqual(listAgenticMarkdown(), [])
  })

  it('main passes when no explicit model pins exist (including unreadable, plain, and unpinned files)', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ghaw-models-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    const wfDir = path.join(dir, '.github', 'workflows')
    mkdirSync(wfDir, { recursive: true })
    const noFm = path.join(wfDir, 'plain.md')
    const noModel = path.join(wfDir, 'default.md')
    const missing = path.join(wfDir, 'missing.md')
    writeFileSync(noFm, '# Documentation only\n', 'utf8')
    writeFileSync(noModel, '---\nengine:\n  id: claude\n---\nbody\n', 'utf8')

    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: [missing, noFm, noModel].join('\n'),
    })

    process.exitCode = undefined
    main()

    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message:
          'gh-aw workflow models: no explicit model pins (all inherit the engine default).',
      },
    ])
  })

  it('main passes with count when all explicit workflow models are canonical', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ghaw-models-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    const canonicalModel = [...KNOWN_MODELS][0]
    assert.ok(canonicalModel, 'KNOWN_MODELS must contain at least one model')

    const wfFile = path.join(dir, 'canonical.md')
    writeFileSync(
      wfFile,
      `---\nengine:\n  model: ${canonicalModel}\n---\nbody\n`,
      'utf8',
    )

    mockState.gitSyncImpl = () => ({ status: 0, stdout: wfFile })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    process.exitCode = undefined
    mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, 0)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message:
          'gh-aw workflow models: 1 explicit model pin(s), all canonical.',
      },
    ])
  })

  it('main fails and reports each off-canonical model pin', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ghaw-models-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    const wfBad = path.join(dir, 'stale.md')
    writeFileSync(
      wfBad,
      '---\nengine:\n  model: stale-nonexistent-model-000\n---\nbody\n',
      'utf8',
    )

    mockState.gitSyncImpl = () => ({ status: 0, stdout: wfBad })

    process.exitCode = undefined
    main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs.length, 2)
    assert.equal(mockState.logs[0]?.level, 'error')
    assert.match(mockState.logs[0]!.message, /1 off-canonical model pin\(s\):/)
    assert.equal(mockState.logs[1]?.level, 'fail')
    assert.match(
      mockState.logs[1]!.message,
      /engine\.model 'stale-nonexistent-model-000' is not canonical/,
    )
  })
})
