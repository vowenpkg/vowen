import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LogCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface ReadCall {
  encoding: string
  target: number | string
}

interface PrCommentMockState {
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  logs: LogCall[]
  readCalls: ReadCall[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  stdinContent: string
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/lint/pr-comment.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.lintPrCommentMocks')

const state: PrCommentMockState = {
  isMainModule: () => true,
  logs: [],
  readCalls: [],
  runMainCalls: [],
  stdinContent: '',
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintPrCommentMocks')]
export function getScriptArgs() {
  return process.argv.slice(2).filter(arg => arg !== '--json')
}
export function getScriptLogger() {
  const push = level => message => state.logs.push({ level, message: String(message) })
  return {
    error: push('error'),
    fail: push('fail'),
    info: push('info'),
    log: push('log'),
    success: push('success'),
    warn: push('warn'),
  }
}
`)

const FS_MOCK_URL = inlineModule(`
import { readFileSync as realReadFileSync } from 'node:fs'
const state = globalThis[Symbol.for('vowen.test.lintPrCommentMocks')]
export function readFileSync(target, encoding) {
  state.readCalls.push({ target, encoding })
  if (target === 0) {
    return state.stdinContent
  }
  return realReadFileSync(target, encoding)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintPrCommentMocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.lintPrCommentMocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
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

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const { main, readInput } =
  await import('../../../../.vowen/scripts/lint/pr-comment.mts')

function resetState(t: test.TestContext, argv: string[] = []): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  t.after(() => {
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
  process.argv = ['node', SCRIPT_PATH, ...argv]
  process.exitCode = undefined
  state.logs.length = 0
  state.readCalls.length = 0
  state.stdinContent = ''
}

test('entrypoint guard registers main with SCRIPT_META', t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.deepEqual(entry.meta, {
    describe:
      'validates a draft PR review comment against the vowen comment format',
    help: `Usage: node .vowen/scripts/lint/pr-comment.mts <draft.md> [flags]

  <draft.md>  the draft comment file, or \`-\` to read stdin
  --quiet     suppress the success message`,
    json: 'result',
  })

  resetState(t, [])
  entry.fn()
  assert.equal(process.exitCode, 1)
  assert.equal(state.logs[0]?.level, 'fail')
  assert.match(state.logs[0]?.message ?? '', /\[lint-pr-comment\] no input\./)
})

test('readInput reads stdin for "-" and "--stdin" and reads disk files otherwise', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-pr-comment-read-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const draftPath = path.join(dir, 'draft.md')
  writeFileSync(draftPath, 'Disk draft body\n', 'utf8')

  resetState(t)
  state.stdinContent = 'Stdin body via dash'
  assert.equal(readInput('-'), 'Stdin body via dash')

  state.stdinContent = 'Stdin body via flag'
  assert.equal(readInput('--stdin'), 'Stdin body via flag')

  assert.equal(readInput(draftPath), 'Disk draft body\n')
  assert.deepEqual(state.readCalls, [
    { encoding: 'utf8', target: 0 },
    { encoding: 'utf8', target: 0 },
    { encoding: 'utf8', target: draftPath },
  ])
})

test('main fails with exitCode 1 when no target is provided', t => {
  resetState(t, ['--quiet'])
  main()

  assert.equal(process.exitCode, 1)
  assert.deepEqual(state.logs, [
    {
      level: 'fail',
      message:
        '[lint-pr-comment] no input. Where: CLI args. Saw: no file path. Wanted: a draft path or "-" for stdin. Fix: node .vowen/scripts/lint/pr-comment.mts <draft.md>',
    },
  ])
})

test('main reports format violations for file paths and stdin and sets exitCode 1', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-pr-comment-bad-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const badDraft = path.join(dir, 'bad.md')
  writeFileSync(
    badDraft,
    'See item 1 for details.\nCo-Authored-By: Claude\n',
    'utf8',
  )

  resetState(t, [badDraft])
  main()

  assert.equal(process.exitCode, 1)
  assert.equal(state.logs[0]?.level, 'fail')
  assert.equal(
    state.logs[0]?.message,
    `[lint-pr-comment] 2 format violation(s) in ${badDraft}:`,
  )
  assert.equal(state.logs[1]?.level, 'fail')
  assert.match(state.logs[1]?.message ?? '', /line 1 \[titled-reference\]/)
  assert.equal(state.logs[2]?.level, 'fail')
  assert.match(state.logs[2]?.message ?? '', /line 2 \[no-ai-attribution\]/)
  assert.deepEqual(state.logs[3], {
    level: 'error',
    message:
      '  Format spec: docs/vowen/agents.md/pr-review-comments.md — fix the draft, then re-run before posting.',
  })

  resetState(t, ['-'])
  state.stdinContent = '```suggest\nbad\n```\n'
  main()

  assert.equal(process.exitCode, 1)
  assert.equal(
    state.logs[0]?.message,
    '[lint-pr-comment] 1 format violation(s) in stdin:',
  )
  assert.match(state.logs[1]?.message ?? '', /line 1 \[native-suggestion\]/)
})

test('main logs success on valid draft and suppresses output with --quiet', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-pr-comment-ok-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const validDraft = path.join(dir, 'valid.md')
  writeFileSync(
    validDraft,
    'Summary of finding 1 _(missing guard)_.\n\n```suggestion\nguard()\n```\n',
    'utf8',
  )

  resetState(t, [validDraft])
  main()

  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.logs, [
    {
      level: 'success',
      message:
        '[lint-pr-comment] draft matches the vowen PR review comment format.',
    },
  ])

  resetState(t, [validDraft, '--quiet'])
  main()

  assert.equal(process.exitCode, undefined)
  assert.deepEqual(state.logs, [])
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lint-pr-comment-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'pr-comment.mts')
  assert.equal(
    parsed.description,
    'validates a draft PR review comment against the vowen comment format',
  )

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/lint\/pr-comment\.mts/,
  )
})
