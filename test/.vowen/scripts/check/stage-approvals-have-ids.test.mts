import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/stage-approvals-have-ids.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)
const PATHS_URL = new URL(
  '../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href
const SCRIPT_OUTPUT_URL = new URL(
  '../../../../.vowen/scripts/process/script-output.mts',
  import.meta.url,
).href
const IS_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/is-main-module.mts',
  import.meta.url,
).href
const RUN_MAIN_URL = new URL(
  '../../../../.vowen/scripts/process/main/run.mts',
  import.meta.url,
).href

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-sahi-suite-'))

interface LogEvent {
  kind: 'error' | 'fail' | 'group' | 'groupEnd'
  message?: string | undefined
}

interface MockState {
  events: LogEvent[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.stageApprovalsMocks')
const mockState: MockState = {
  events: [],
  repoRoot: tmpRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_QUERY = '?sahi-mock=1'
const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stageApprovalsMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stageApprovalsMocks')]
          const logger = {
            error: message => state.events.push({ kind: 'error', message }),
            fail: message => state.events.push({ kind: 'fail', message }),
            group: () => state.events.push({ kind: 'group' }),
            groupEnd: () => state.events.push({ kind: 'groupEnd' }),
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
          const state = globalThis[Symbol.for('vowen.test.stageApprovalsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === SCRIPT_OUTPUT_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { findIdlessApprovals, isCommentLine, main, namesAnId } =
  await import('../../../../.vowen/scripts/check/stage-approvals-have-ids.mts')

function initGitRepo(dir: string, files: Record<string, string>): void {
  const initRes = spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' })
  assert.equal(initRes.status, 0, initRes.stderr)
  const entries = Object.entries(files)
  for (let index = 0, { length } = entries; index < length; index += 1) {
    const [relPath, content] = entries[index]!
    const fullPath = path.join(dir, relPath)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content, 'utf8')
  }
  const addRes = spawnSync('git', ['add', '.'], { cwd: dir, encoding: 'utf8' })
  assert.equal(addRes.status, 0, addRes.stderr)
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { force: true, recursive: true })
})

describe('stage-approvals-have-ids', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
    mockState.events.length = 0
  })

  it('classifies trailing argv tokens via namesAnId', () => {
    assert.equal(namesAnId(']'), false)
    assert.equal(namesAnId(', ]'), false)
    assert.equal(namesAnId(',   '), false)
    assert.equal(namesAnId(", '--yes']"), false)
    assert.equal(namesAnId(', "--otp"]'), false)
    assert.equal(namesAnId(', `-y`]'), false)
    assert.equal(namesAnId(', --yes]'), false)
    assert.equal(namesAnId(', stageId]'), true)
    assert.equal(namesAnId(', ...ids]'), true)
    assert.equal(namesAnId(", 'stg_123']"), true)
    assert.equal(namesAnId(', `${id}`]'), true)
  })

  it('identifies comment lines via isCommentLine', () => {
    assert.equal(isCommentLine('  // comment'), true)
    assert.equal(isCommentLine('  /* block opener'), true)
    assert.equal(isCommentLine('   * block continuation'), true)
    assert.equal(isCommentLine("  const args = ['stage', 'approve']"), false)
  })

  it('finds id-less stage approve argvs while ignoring valid calls and comments', () => {
    const sample = [
      "const okVar = ['stage', 'approve', stageId]",
      'const okLit = ["stage", "approve", "stg_1"]',
      "// const ignoredLine = ['stage', 'approve']",
      "/* const ignoredOpen = ['stage', 'approve'] */",
      " * const ignoredStar = ['stage', 'approve']",
      "const badBare = ['stage', 'approve']",
      'const badFlag = ["stage", "approve", "--yes"]',
    ].join('\r\n')

    const hits = findIdlessApprovals('src/approve.mts', sample)
    assert.deepEqual(hits, [
      {
        file: 'src/approve.mts',
        line: 6,
        text: "const badBare = ['stage', 'approve']",
      },
      {
        file: 'src/approve.mts',
        line: 7,
        text: 'const badFlag = ["stage", "approve", "--yes"]',
      },
    ])
  })

  it('runs main() across skipped test files, missing/unreadable tracked files, clean, quiet, and failing repos', async t => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    initGitRepo(tmpRoot, {
      'src/approve.mts': "export const argv = ['stage', 'approve', stageId]\n",
      'src/missing.mts': "export const gone = ['stage', 'approve']\n",
      'src/unreadable.mts': "export const locked = ['stage', 'approve']\n",
      'test/fixture.mts': "export const fixture = ['stage', 'approve']\n",
    })
    unlinkSync(path.join(tmpRoot, 'src/missing.mts'))
    const unreadablePath = path.join(tmpRoot, 'src/unreadable.mts')
    chmodSync(unreadablePath, 0o000)
    t.after(() => {
      chmodSync(unreadablePath, 0o644)
    })

    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const debugCalls: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      debugCalls.push(args)
    })

    process.argv = ['node', 'stage-approvals-have-ids.mts']
    process.exitCode = 0
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 1)
    assert.match(String(debugCalls[0]?.[0]), /every stage approve names its id/)

    debugCalls.length = 0
    process.argv = ['node', 'stage-approvals-have-ids.mts', '--quiet']
    await main()
    assert.equal(process.exitCode, 0)
    assert.equal(debugCalls.length, 0)

    writeFileSync(
      path.join(tmpRoot, 'src/bad.mts'),
      "export const bad = ['stage', 'approve']\n",
      'utf8',
    )
    const addRes = spawnSync('git', ['add', 'src/bad.mts'], {
      cwd: tmpRoot,
      encoding: 'utf8',
    })
    assert.equal(addRes.status, 0, addRes.stderr)

    process.argv = ['node', 'stage-approvals-have-ids.mts']
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.events[0]?.kind, 'fail')
    assert.match(
      mockState.events[0]?.message ?? '',
      /1 stage approve\(s\) promote whatever is staged/,
    )
    assert.equal(mockState.events[1]?.kind, 'group')
    assert.ok(
      mockState.events.some(
        e =>
          e.kind === 'error' &&
          (e.message ?? '').includes(
            "src/bad.mts:1 - export const bad = ['stage', 'approve']",
          ),
      ),
    )
    assert.equal(mockState.events.at(-1)?.kind, 'groupEnd')
  })

  it('answers --help and --describe --json as a CLI entrypoint', () => {
    const helpRes = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /stage-approvals-have-ids\.mts/)

    const descRes = spawnSync(
      process.execPath,
      [TARGET_PATH, '--describe', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(descRes.status, 0, descRes.stderr)
    assert.match(descRes.stdout, /stage approve/)
  })
})
