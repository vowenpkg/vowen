import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { frontmatterHashOf } from '../../../../.vowen/scripts/lib/gh-aw-frontmatter-hash.mts'

interface LogEntry {
  readonly level: 'error' | 'fail' | 'log'
  readonly message: string
}

interface GitResult {
  status: number | null
  stdout: unknown
}

interface GhAwLocksMockState {
  files: Map<string, string>
  gitSyncImpl: (args: readonly string[], options: unknown) => GitResult
  logs: LogEntry[]
  readCount: Map<string, number>
  readThrowOnCall: Map<string, number>
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/gh-aw-locks-are-current.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_KEY = Symbol.for('vowen.test.ghAwLocksAreCurrentMocks')

const mockState: GhAwLocksMockState = {
  files: new Map(),
  gitSyncImpl: () => ({ status: 0, stdout: '' }),
  logs: [],
  readCount: new Map(),
  readThrowOnCall: new Map(),
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const GIT_EXEC_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.ghAwLocksAreCurrentMocks')]
export function gitSync(args, options) {
  return state.gitSyncImpl(args, options)
}
`)

const FS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.ghAwLocksAreCurrentMocks')]
export function existsSync(filePath) {
  return state.files.has(filePath)
}
export function readFileSync(filePath) {
  const next = (state.readCount.get(filePath) ?? 0) + 1
  state.readCount.set(filePath, next)
  if (state.readThrowOnCall.get(filePath) === next) {
    throw new Error('EACCES: ' + filePath)
  }
  if (!state.files.has(filePath)) {
    throw new Error('ENOENT: ' + filePath)
  }
  return state.files.get(filePath)
}
`)

const LOGGER_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.ghAwLocksAreCurrentMocks')]
export function getScriptLogger() {
  return {
    log: message => state.logs.push({ level: 'log', message }),
    error: message => state.logs.push({ level: 'error', message }),
    fail: message => state.logs.push({ level: 'fail', message }),
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const RUN_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.ghAwLocksAreCurrentMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: GIT_EXEC_MOCK_URL }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: LOGGER_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: RUN_MAIN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/gh-aw-locks-are-current.mts')

const { bodyHashOf, embeddedBodyHash, main } = mod

const originalExitCode = process.exitCode

afterEach(() => {
  mockState.files.clear()
  mockState.gitSyncImpl = () => ({ status: 0, stdout: '' })
  mockState.logs = []
  mockState.readCount.clear()
  mockState.readThrowOnCall.clear()
  process.exitCode = originalExitCode
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function makeLockText(bodyHash?: string, frontmatterHash?: string): string {
  const payload: Record<string, string> = {}
  if (bodyHash !== undefined) {
    payload.body_hash = bodyHash
  }
  if (frontmatterHash !== undefined) {
    payload.frontmatter_hash = frontmatterHash
  }
  return `# gh-aw-metadata: ${JSON.stringify(payload)}\nname: Workflow\n`
}

describe('gh-aw-locks-are-current', () => {
  it('bodyHashOf hashes trimmed markdown body and preserves internal --- dividers', () => {
    const md = [
      '---',
      'on: issues',
      '---',
      '',
      'Line 1',
      '---',
      'Line 2',
      '',
    ].join('\n')
    const expected = crypto
      .createHash('sha256')
      .update('Line 1\n---\nLine 2')
      .digest('hex')
    assert.equal(bodyHashOf(md), expected)
  })

  it('embeddedBodyHash extracts body_hash or returns undefined', () => {
    assert.equal(
      embeddedBodyHash('# gh-aw-metadata: {"body_hash":"deadbeef1234"}'),
      'deadbeef1234',
    )
    assert.equal(embeddedBodyHash('name: plain'), undefined)
  })

  it('entrypoint guard registers main via runMain', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('main handles git failure, thrown gitSync, and Buffer stdout with no agentic workflows', () => {
    mockState.gitSyncImpl = () => ({ status: 1, stdout: '' })
    main()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logs[0]?.message ?? '', /no agentic workflows/)

    mockState.logs = []
    mockState.gitSyncImpl = () => {
      throw new Error('git unavailable')
    }
    main()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logs[0]?.message ?? '', /no agentic workflows/)

    mockState.logs = []
    mockState.files.set('.github/workflows/README.md', '# Plain doc\n')
    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: Buffer.from(
        '.github/workflows/README.md\n.github/workflows/ghost.md\n',
      ),
    })
    main()
    assert.equal(process.exitCode, 0)
    assert.match(mockState.logs[0]?.message ?? '', /no agentic workflows/)
  })

  it('main passes when workflow body, frontmatter, and imports match lock hashes', () => {
    const mdPath = '.github/workflows/triage.md'
    const lockPath = '.github/workflows/triage.lock.yml'
    const sharedPath = '.github/workflows/shared.md'
    const mdText = [
      '---',
      'on: issues',
      'imports:',
      '  - shared.md',
      '  - missing.md',
      '---',
      'Run triage',
    ].join('\n')
    const sharedText = '---\npermissions: read-all\n---\n'

    mockState.files.set(mdPath, mdText)
    mockState.files.set(sharedPath, sharedText)
    const bHash = bodyHashOf(mdText)
    const fmHash = frontmatterHashOf(mdText, {
      baseDir: '.github/workflows',
      readFile: file => mockState.files.get(file),
    })
    assert.ok(fmHash)
    mockState.files.set(lockPath, makeLockText(bHash, fmHash))
    mockState.gitSyncImpl = () => ({ status: 0, stdout: `${mdPath}\n` })

    mockState.runMainCalls[0]?.fn()

    assert.equal(process.exitCode, 0)
    assert.equal(mockState.logs.length, 1)
    assert.match(
      mockState.logs[0]?.message ?? '',
      /1 workflow\(s\) in sync with their \.md source/,
    )
  })

  it('main reports missing lock, unreadable source/lock, missing hashes, unhashable frontmatter, and hash mismatches', () => {
    const mdMissingLock = '.github/workflows/a-missing.md'
    mockState.files.set(mdMissingLock, '---\non: push\n---\nA\n')

    const mdUnreadableSecond = '.github/workflows/b-unreadable.md'
    mockState.files.set(mdUnreadableSecond, '---\non: push\n---\nB\n')
    mockState.files.set('.github/workflows/b-unreadable.lock.yml', 'x')
    mockState.readThrowOnCall.set(mdUnreadableSecond, 2)

    const mdNoBodyHash = '.github/workflows/c-no-body.md'
    mockState.files.set(mdNoBodyHash, '---\non: push\n---\nC\n')
    mockState.files.set('.github/workflows/c-no-body.lock.yml', 'name: plain\n')

    const mdStaleBody = '.github/workflows/d-stale-body.md'
    mockState.files.set(mdStaleBody, '---\non: push\n---\nD\n')
    mockState.files.set(
      '.github/workflows/d-stale-body.lock.yml',
      makeLockText('0000000000000000', '1111111111111111'),
    )

    const mdNoFmHash = '.github/workflows/e-no-fm.md'
    const mdNoFmText = '---\non: push\n---\nE\n'
    mockState.files.set(mdNoFmHash, mdNoFmText)
    mockState.files.set(
      '.github/workflows/e-no-fm.lock.yml',
      makeLockText(bodyHashOf(mdNoFmText)),
    )

    const mdUnclosedFm = '.github/workflows/f-unclosed.md'
    const mdUnclosedText = '---\non: push\nunclosed\n'
    mockState.files.set(mdUnclosedFm, mdUnclosedText)
    mockState.files.set(
      '.github/workflows/f-unclosed.lock.yml',
      makeLockText(bodyHashOf(mdUnclosedText), '1111111111111111'),
    )

    const mdStaleFm = '.github/workflows/g-stale-fm.md'
    const mdStaleFmText = '---\non: push\n---\nG\n'
    mockState.files.set(mdStaleFm, mdStaleFmText)
    mockState.files.set(
      '.github/workflows/g-stale-fm.lock.yml',
      makeLockText(bodyHashOf(mdStaleFmText), 'aaaaaaaaaaaaaaaa'),
    )

    mockState.gitSyncImpl = () => ({
      status: 0,
      stdout: [
        mdMissingLock,
        mdUnreadableSecond,
        mdNoBodyHash,
        mdStaleBody,
        mdNoFmHash,
        mdUnclosedFm,
        mdStaleFm,
      ].join('\n'),
    })

    main()

    assert.equal(process.exitCode, 1)
    const fails = mockState.logs.filter(l => l.level === 'fail')
    assert.equal(fails.length, 7)
    assert.match(fails[0]?.message ?? '', /no compiled/)
    assert.match(fails[1]?.message ?? '', /could not read source\/lock/)
    assert.match(fails[2]?.message ?? '', /no body_hash/)
    assert.match(fails[3]?.message ?? '', /body changed without recompiling/)
    assert.match(fails[4]?.message ?? '', /no frontmatter_hash/)
    assert.match(fails[5]?.message ?? '', /frontmatter is unhashable/)
    assert.match(
      fails[6]?.message ?? '',
      /frontmatter changed without recompiling/,
    )
  })
})
