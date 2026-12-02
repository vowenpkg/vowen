import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  UntrackAction,
  UntrackExecFailure,
} from '../../../../.vowen/scripts/checks/untrack-offenders.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface HandoffMockState {
  executeCalls: Array<{ actions: UntrackAction[]; repoRoot: string }>
  executeHandler: (
    actions: UntrackAction[],
    repoRoot: string,
  ) => UntrackExecFailure[]
  fails: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  spawnCalls: Array<{ args: string[]; cmd: string; opts: unknown }>
  spawnHandler: (
    cmd: string,
    args: string[],
    opts: unknown,
  ) => Promise<{ stdout?: string | undefined }>
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.handoffDocsAreUntracked')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-handoff-docs-root-'),
)

const state: HandoffMockState = {
  executeCalls: [],
  executeHandler: () => [],
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
  spawnCalls: [],
  spawnHandler: async () => ({ stdout: '' }),
  warns: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/handoff-docs-are-untracked.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:handoff-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:handoff-logger' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:handoff-child-process' }
      }
      if (specifier === '../checks/untrack-offenders.mts') {
        return { shortCircuit: true, url: 'mock:handoff-untrack' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:handoff-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:handoff-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:handoff-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.handoffDocsAreUntracked')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:handoff-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.handoffDocsAreUntracked')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
              warn: msg => s.warns.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:handoff-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.handoffDocsAreUntracked')]
          export function spawn(cmd, args, opts) {
            s.spawnCalls.push({ cmd, args, opts })
            return s.spawnHandler(cmd, args, opts)
          }
        `,
      }
    }
    if (url === 'mock:handoff-untrack') {
      const realUntrackUrl = pathToFileURL(
        path.resolve(
          import.meta.dirname,
          '../../../../.vowen/scripts/checks/untrack-offenders.mts',
        ),
      ).href
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { formatUntrackAction, planUntrackActions } from ${JSON.stringify(realUntrackUrl)}
          const s = globalThis[Symbol.for('vowen.test.handoffDocsAreUntracked')]
          export { formatUntrackAction, planUntrackActions }
          export function executeUntrackActions(actions, repoRoot) {
            s.executeCalls.push({ actions, repoRoot })
            return s.executeHandler(actions, repoRoot)
          }
        `,
      }
    }
    if (url === 'mock:handoff-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.handoffDocsAreUntracked')].isMain
          }
        `,
      }
    }
    if (url === 'mock:handoff-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.handoffDocsAreUntracked')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { PLANS_DIR, findTrackedHandoffDocs, isHandoffDoc, main, planFix } =
  await import('../../../../.vowen/scripts/check/handoff-docs-are-untracked.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

afterEach(() => {
  state.executeCalls.length = 0
  state.executeHandler = () => []
  state.fails.length = 0
  state.logs.length = 0
  state.spawnCalls.length = 0
  state.spawnHandler = async () => ({ stdout: '' })
  state.warns.length = 0
  process.exitCode = undefined
})

async function withArgv<T>(argv: string[], fn: () => Promise<T>): Promise<T> {
  const previous = process.argv
  process.argv = ['node', 'handoff-docs-are-untracked.mts', ...argv]
  try {
    return await fn()
  } finally {
    process.argv = previous
  }
}

describe('handoff-docs-are-untracked', () => {
  it('isHandoffDoc matches basename suffix variants only', () => {
    assert.equal(PLANS_DIR, '.claude/plans')
    assert.equal(isHandoffDoc('handoff.md'), true)
    assert.equal(isHandoffDoc('docs/HANDOFF.md'), true)
    assert.equal(isHandoffDoc('docs/session-handoff.md'), true)
    assert.equal(isHandoffDoc('docs\\a.handoff.mdx'), true)
    assert.equal(isHandoffDoc('notes/x-handoff.markdown'), true)
    assert.equal(isHandoffDoc('notes/x.handoff.txt'), true)

    assert.equal(
      isHandoffDoc('.claude/hooks/vowen/handoff-command-nudge/index.mts'),
      false,
    )
    assert.equal(isHandoffDoc('docs/handoff-notes.md'), false)
    assert.equal(isHandoffDoc('docs/myhandoff.md'), false)
    assert.equal(isHandoffDoc('docs/handoff.json'), false)
  })

  it('findTrackedHandoffDocs filters, normalizes, and sorts git ls-files output', () => {
    const raw = [
      '',
      'src/index.mts',
      'docs\\z-handoff.md\r',
      '.claude/hooks/vowen/session-handoff-nudge/README.md',
      'a/HANDOFF.txt',
      '',
    ].join('\n')
    assert.deepEqual(findTrackedHandoffDocs(raw), [
      'a/HANDOFF.txt',
      'docs/z-handoff.md',
    ])
  })

  it('planFix builds move-to-plans untrack actions', () => {
    assert.deepEqual(planFix([]), [])
    assert.deepEqual(planFix(['docs/a-handoff.md']), [
      { cmd: 'mkdir', args: ['-p', '.claude/plans'] },
      { cmd: 'git', args: ['rm', '--cached', '--', 'docs/a-handoff.md'] },
      { cmd: 'mv', args: ['docs/a-handoff.md', '.claude/plans/'] },
    ])
  })

  it('main exits 0 vacuously when git is unavailable', async () => {
    state.spawnHandler = async () => {
      throw new Error('git not found')
    }
    process.exitCode = 1
    await withArgv([], () => main())
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [])
    assert.deepEqual(state.fails, [])
  })

  it('main logs success message unless --quiet when clean and registers entrypoint', async () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    state.spawnHandler = async () => ({ stdout: undefined })
    await withArgv(
      [],
      async () => (await state.runMainCalls[0]!.fn()) as Promise<void>,
    )
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [
      'handoff-docs-are-untracked: no handoff doc is tracked.',
    ])

    state.logs.length = 0
    await withArgv(['--quiet'], () => main())
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [])
  })

  it('main reports tracked handoff docs and exits 1 without --fix', async () => {
    state.spawnHandler = async () => ({
      stdout: 'docs/session-handoff.md\nREADME.md\n',
    })
    await withArgv([], () => main())
    assert.equal(process.exitCode, 1)
    assert.equal(state.executeCalls.length, 0)
    assert.equal(state.fails.length, 3)
    assert.match(state.fails[0]!, /1 handoff doc\(s\) are git-tracked:/)
    assert.equal(state.fails[1], '  docs/session-handoff.md')
    assert.match(state.fails[2]!, /re-run with `--fix`/)
  })

  it('main --fix executes plan, warns on step failures, re-checks, and decides exit from re-check', async () => {
    let callCount = 0
    state.spawnHandler = async () => {
      callCount += 1
      return callCount === 1
        ? { stdout: 'docs/first-handoff.md\n' }
        : { stdout: '' }
    }
    state.executeHandler = () => [
      {
        action: {
          cmd: 'mv',
          args: ['docs/first-handoff.md', '.claude/plans/'],
        },
        detail: 'already moved',
      },
    ]

    await withArgv(['--fix'], () => main())
    assert.equal(process.exitCode, 0)
    assert.equal(state.executeCalls.length, 1)
    assert.equal(state.executeCalls[0]?.repoRoot, tempRepoRoot)
    assert.equal(state.warns.length, 1)
    assert.match(
      state.warns[0]!,
      /fix step failed: mv docs\/first-handoff\.md \.claude\/plans\/ — already moved/,
    )
    assert.deepEqual(state.logs, [
      'handoff-docs-are-untracked: no handoff doc is tracked.',
    ])

    // Residual offender after --fix keeps exitCode = 1
    state.logs.length = 0
    state.warns.length = 0
    state.executeHandler = () => []
    state.spawnHandler = async () => ({
      stdout: 'docs/still-here-handoff.md\n',
    })
    await withArgv(['--fix'], () => main())
    assert.equal(process.exitCode, 1)
    assert.match(
      state.fails[0]!,
      /1 handoff doc\(s\) are git-tracked after --fix:/,
    )

    // Re-check returning undefined falls back to []
    let seq = 0
    state.fails.length = 0
    state.spawnHandler = async () => {
      seq += 1
      if (seq === 1) {
        return { stdout: 'docs/gone-handoff.md\n' }
      }
      throw new Error('git vanished')
    }
    await withArgv(['--fix', '--quiet'], () => main())
    assert.equal(process.exitCode, 0)
  })
})
