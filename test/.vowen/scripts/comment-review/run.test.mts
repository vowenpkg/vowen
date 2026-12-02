import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, mock } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { CommentReviewCache } from '../../../../.vowen/scripts/comment-review/cache.mts'
import type { CommentUnit } from '../../../../.vowen/scripts/comment-review/types.mts'
import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'

interface SpawnSyncResultMock {
  error?: Error | undefined
  status: number | null
  stderr: string
  stdout: string
}

interface RunMockState {
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: {
      describe: string
      help: string
      json: string
    }
  }>
  spawnSync: (
    command: string,
    args?: readonly string[],
    options?: Record<string, unknown>,
  ) => SpawnSyncResultMock
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/comment-review/run.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.comment-review.run.mocks')

const state: RunMockState = {
  isMainModule: () => true,
  runMainCalls: [],
  spawnSync: () => ({ status: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const CHILD_PROCESS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.comment-review.run.mocks')]
export function spawnSync(command, args, options) {
  return state.spawnSync(command, args, options)
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.comment-review.run.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.comment-review.run.mocks')]
export function isJsonRequested(argv) {
  return argv.includes('--json')
}
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const CLIENT_MOCK_URL = inlineModule(`
export async function evaluateJudgment() {
  return { ok: false, status: 'unavailable' }
}
`)

const BALANCER_MOCK_URL = inlineModule(`
export async function verifyTypeSafeLocalModels() {}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: CHILD_PROCESS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === '../ai/typed-judgment/client.mts') {
        return { shortCircuit: true, url: CLIENT_MOCK_URL }
      }
      if (specifier === '../ai/balancer/typesafe-client.mts') {
        return { shortCircuit: true, url: BALANCER_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
})

const runModule =
  await import('../../../../.vowen/scripts/comment-review/run.mts')

function setProcessArgv(t: test.TestContext, argv: readonly string[]): void {
  const previous = process.argv
  process.argv = [...argv]
  t.after(() => {
    process.argv = previous
  })
}

function captureLogs(t: test.TestContext): string[] {
  const messages: string[] = []
  const logMock = mock.method(
    getDefaultLogger(),
    'log',
    (...args: unknown[]) => {
      messages.push(args.map(String).join(' '))
      return getDefaultLogger()
    },
  )
  t.after(() => {
    logMock.mock.restore()
  })
  return messages
}

function makeTempCache(t: test.TestContext): CommentReviewCache {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-comment-review-cache-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return new CommentReviewCache(dir)
}

function makeSuccessJudgment(
  accuracy: 'contradicted' | 'not_checkable' | 'supported' = 'supported',
  model = 'jev-1.13.0',
) {
  return async () => ({
    ok: true as const,
    answers: {
      accuracy: {
        probabilities: {
          contradicted: accuracy === 'contradicted' ? 0.91 : 0.03,
          insufficient_context: 0.03,
          not_checkable: accuracy === 'not_checkable' ? 0.91 : 0.03,
          supported: accuracy === 'supported' ? 0.91 : 0.03,
        },
        type: 'choice' as const,
      },
      context: {
        probabilities: {
          insufficient: 0.05,
          sufficient: 0.95,
        },
        type: 'choice' as const,
      },
      usefulness: {
        probabilities: {
          adds_context: 0.85,
          required_metadata: 0.05,
          restates_code: 0.05,
          uncertain: 0.05,
        },
        type: 'choice' as const,
      },
    },
    receipt: {
      attemptCount: 1,
      model,
      profile: 'explicit-v1' as const,
      usage: { inputTokens: 12, outputTokens: 4 },
    },
  })
}

function makeUnit(overrides: Partial<CommentUnit> = {}): CommentUnit {
  return {
    attachment: 'statement',
    column: 1,
    endColumn: 20,
    endLine: 1,
    endOffset: 20,
    extraction: 'ast',
    kind: 'line',
    language: 'typescript',
    line: 1,
    offset: 0,
    path: 'src/a.ts',
    protected: false,
    snapshotHash: 'snap-a',
    text: '// Check invariant',
    ...overrides,
  }
}

test('entrypoint guard registers SCRIPT_META and invokes main with defaults', async t => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(entry.meta.json, 'native')
  assert.match(entry.meta.describe, /extracts bounded code comments/)
  assert.match(entry.meta.help, /Usage: pnpm run review:comments/)

  setProcessArgv(t, ['node', 'run.mts', '--all'])
  const logs = captureLogs(t)
  state.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })

  const code = await entry.fn()
  assert.equal(code, 0)
  assert.equal(logs.length, 1)
  assert.match(logs[0]!, /^Incomplete coverage: not-opted-in/)
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-comment-review-cli-'))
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
  assert.equal(parsed.name, 'run.mts')
  assert.match(parsed.description, /extracts bounded code comments/)

  const helpRun = nodeSpawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /Usage: pnpm run review:comments/)
})

test('parseChangedCommentLines and changedCommentLines handle all scope kinds', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +4 @@',
    '@@ -3,0 +10,2 @@',
    '@@ -7,2 +20,0 @@',
  ].join('\n')

  assert.deepEqual([...runModule.parseChangedCommentLines(diff)], [4, 10, 11])

  const calls: Array<readonly string[]> = []
  const git = (args: readonly string[]) => {
    calls.push(args)
    return '@@ -1 +2 @@\n'
  }

  assert.equal(
    runModule.changedCommentLines({ kind: 'all' }, 'src/a.ts', git).size,
    0,
  )
  assert.deepEqual(
    [...runModule.changedCommentLines({ kind: 'staged' }, 'src/a.ts', git)],
    [2],
  )
  assert.deepEqual(
    [
      ...runModule.changedCommentLines(
        { base: 'main', head: 'HEAD', kind: 'revision' },
        'src/a.ts',
        git,
      ),
    ],
    [2],
  )
  assert.deepEqual(
    [...runModule.changedCommentLines({ kind: 'modified' }, 'src/a.ts', git)],
    [2],
  )

  assert.deepEqual(calls, [
    ['diff', '--cached', '--unified=0', '--no-color', '--', 'src/a.ts'],
    ['diff', '--unified=0', '--no-color', 'main', 'HEAD', '--', 'src/a.ts'],
    ['diff', '--unified=0', '--no-color', 'HEAD', '--', 'src/a.ts'],
  ])
})

test('collectCommentUnits handles all, staged, revision, modified, symlinks, and missing files', t => {
  const tmpDir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-comment-review-files-'),
  )
  t.after(() => rmSync(tmpDir, { force: true, recursive: true }))

  const realFile = path.join(tmpDir, 'real.ts')
  const linkFile = path.join(tmpDir, 'link.ts')
  const missingFile = path.join(tmpDir, 'missing.ts')
  writeFileSync(
    realFile,
    [
      '// Real comment',
      'const x = 1',
      '// Unchanged comment',
      'const y = 2',
    ].join('\n'),
    'utf8',
  )
  symlinkSync(realFile, linkFile)

  // Scope: all using filesystem reads (regular file, symlink, missing file)
  const allUnits = runModule.collectCommentUnits(
    { kind: 'all' },
    {
      git: args => {
        assert.deepEqual(args, ['ls-files'])
        return [
          realFile,
          linkFile,
          missingFile,
          'node_modules/ignored.ts',
        ].join('\n')
      },
    },
  )
  assert.equal(allUnits.length, 2)
  assert.equal(allUnits[0]!.path, realFile)

  // Scope: staged (uses git show :<path> and filters to changed/adjacent lines)
  const stagedUnits = runModule.collectCommentUnits(
    { kind: 'staged' },
    {
      git: args => {
        if (args[0] === 'diff' && args.includes('--name-only')) {
          return 'src/staged.ts\n'
        }
        if (args[0] === 'show') {
          assert.equal(args[1], ':src/staged.ts')
          return [
            '// Line 1 comment',
            'const a = 1',
            '// Adjacent to changed line 4',
            'const b = 2',
            '// Untouched line 5',
            'const c = 3',
          ].join('\n')
        }
        if (args[0] === 'diff' && args.includes('--unified=0')) {
          return '@@ -1 +1 @@\n@@ -4 +4 @@\n'
        }
        throw new Error(`Unexpected git args: ${args.join(' ')}`)
      },
    },
  )
  assert.deepEqual(
    stagedUnits.map(unit => unit.text),
    ['Line 1 comment', 'Adjacent to changed line 4'],
  )

  // Scope: revision (uses git show <head>:<path>)
  const revisionUnits = runModule.collectCommentUnits(
    { base: 'v1', head: 'v2', kind: 'revision' },
    {
      git: args => {
        if (args[0] === 'diff' && args.includes('--name-only')) {
          assert.deepEqual(args, [
            'diff',
            '--name-only',
            '--diff-filter=ACMR',
            'v1',
            'v2',
          ])
          return 'src/rev.ts\n'
        }
        if (args[0] === 'show') {
          assert.equal(args[1], 'v2:src/rev.ts')
          return '// Revision comment\nconst rev = true\n'
        }
        return '@@ -1 +1 @@\n'
      },
    },
  )
  assert.equal(revisionUnits.length, 1)
  assert.equal(revisionUnits[0]!.text, 'Revision comment')

  // Scope: modified (deduplicates tracked + untracked, uses readWorkingFile)
  const modifiedUnits = runModule.collectCommentUnits(
    { kind: 'modified' },
    {
      git: args => {
        if (args[0] === 'diff' && args.includes('--name-only')) {
          return 'src/dup.ts\nsrc/missing.ts\n'
        }
        if (args[0] === 'ls-files') {
          return 'src/dup.ts\nsrc/untracked.ts\n'
        }
        return '@@ -1 +1 @@\n'
      },
      readWorkingFile: filePath => {
        if (filePath === 'src/dup.ts') {
          return '// Tracked comment\nconst d = 1\n'
        }
        if (filePath === 'src/untracked.ts') {
          return '// Untracked comment\nconst u = 1\n'
        }
        return undefined
      },
    },
  )
  assert.deepEqual(
    modifiedUnits.map(unit => unit.text),
    ['Tracked comment', 'Untracked comment'],
  )
})

test('runGit handles success, non-zero exit, and spawn errors', t => {
  t.after(() => {
    state.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })
  })

  state.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })
  assert.deepEqual(runModule.collectCommentUnits({ kind: 'all' }), [])

  state.spawnSync = () => ({ status: 128, stderr: 'fatal', stdout: '' })
  assert.throws(() => runModule.collectCommentUnits({ kind: 'all' }), {
    message: 'git exited with status 128',
  })

  const enoent = new Error('spawn git ENOENT')
  state.spawnSync = () => ({
    error: enoent,
    status: null,
    stderr: '',
    stdout: '',
  })
  assert.throws(
    () => runModule.collectCommentUnits({ kind: 'all' }),
    error => {
      return error === enoent
    },
  )
})

test('main handles doctor command in ready, unavailable, json, and error modes', async t => {
  const logs = captureLogs(t)

  setProcessArgv(t, ['node', 'run.mts', 'doctor'])
  assert.equal(
    await runModule.main({
      argv: ['doctor'],
      verifyProvider: async () => {},
    }),
    0,
  )
  assert.equal(
    logs.at(-1),
    JSON.stringify(
      {
        adapter: 'authenticated-loopback',
        providerReady: true,
        status: 'ready',
      },
      undefined,
      2,
    ),
  )

  setProcessArgv(t, ['node', 'run.mts', 'doctor', '--json'])
  assert.equal(
    await runModule.main({
      argv: ['doctor'],
      verifyProvider: async () => {
        throw new Error('offline')
      },
    }),
    0,
  )
  assert.equal(
    logs.at(-1),
    JSON.stringify({
      adapter: 'authenticated-loopback',
      providerReady: false,
      status: 'unavailable',
    }),
  )

  await assert.rejects(
    () => runModule.main({ argv: ['doctor', '--send'] }),
    /unsupported options/,
  )
})

test('main validates args, budget bounds, and logging modes', async t => {
  const logs = captureLogs(t)
  const cache = makeTempCache(t)

  for (const badArgs of [
    ['--unknown'],
    ['--all', '--all'],
    ['--budget'],
    ['--base', '--head'],
  ]) {
    await assert.rejects(() => runModule.main({ argv: badArgs }), /failed/)
  }

  for (const badBudget of ['0', '1001', 'abc', '1.5']) {
    await assert.rejects(
      () =>
        runModule.main({
          argv: ['--budget', badBudget],
          git: () => '',
        }),
      TypeError,
    )
  }

  // Provider unavailable branch without --json
  setProcessArgv(t, ['node', 'run.mts', '--all', '--send', '--budget', '5'])
  assert.equal(
    await runModule.main({
      argv: ['--all', '--send', '--budget', '5'],
      cache,
      git: () => 'src/a.ts\n',
      readWorkingFile: () => '// Comment\nconst a = 1\n',
    }),
    0,
  )
  assert.match(logs.at(-1)!, /provider unavailable; 1 eligible comment unit/)

  // Complete branch without --json
  setProcessArgv(t, ['node', 'run.mts', '--all', '--send'])
  assert.equal(
    await runModule.main({
      argv: ['--all', '--send'],
      cache: makeTempCache(t),
      evaluateJudgment: makeSuccessJudgment('supported'),
      git: () => 'src/a.ts\n',
      readWorkingFile: () => '// Comment\nconst a = 1\n',
    }),
    0,
  )
  assert.match(
    logs.at(-1)!,
    /^Comment review complete; evaluated 1; candidates 1; skipped 0\.$/,
  )

  // JSON mode output
  setProcessArgv(t, ['node', 'run.mts', '--all', '--json'])
  assert.equal(
    await runModule.main({
      git: () => '',
    }),
    0,
  )
  const parsed = JSON.parse(logs.at(-1)!) as { exitReason: string }
  assert.equal(parsed.exitReason, 'not-opted-in')
})

test('createCommentReviewReport covers all exitReason and skippedReasons branches', async t => {
  const cache = makeTempCache(t)
  const unitA = makeUnit({ path: 'src/a.ts', text: '// A' })
  const unitB = makeUnit({ path: 'src/b.ts', text: '// B' })

  // 1. Not opted in with 0 units vs >0 units
  const emptyDry = await runModule.createCommentReviewReport({
    args: [],
    consentAccepted: false,
    git: () => '',
    maxUnits: 40,
    options: {},
    scope: { kind: 'modified' },
    units: [],
  })
  assert.equal(emptyDry.exitReason, 'not-opted-in')
  assert.equal(emptyDry.scope, 'modified')
  assert.deepEqual(emptyDry.skippedReasons, Object.create(null))

  const nonEmptyDry = await runModule.createCommentReviewReport({
    args: ['--all'],
    consentAccepted: false,
    git: () => '',
    maxUnits: 40,
    options: {},
    scope: { kind: 'all' },
    units: [unitA],
  })
  assert.equal(nonEmptyDry.exitReason, 'not-opted-in')
  assert.deepEqual(nonEmptyDry.skippedReasons, { 'not-opted-in': 1 })

  // 2. Default cache fallback when units is empty & evaluateJudgment undefined
  const noEval = await runModule.createCommentReviewReport({
    args: ['--send'],
    consentAccepted: true,
    git: () => '',
    maxUnits: 40,
    options: {},
    scope: { kind: 'modified' },
    units: [],
  })
  assert.equal(noEval.exitReason, 'provider-unavailable')

  // 3. Aborted signal with budget shortfall (cancelled)
  const controller = new AbortController()
  controller.abort()
  const cancelled = await runModule.createCommentReviewReport({
    args: ['--send'],
    consentAccepted: true,
    git: () => '',
    maxUnits: 40,
    options: {
      cache,
      evaluateJudgment: makeSuccessJudgment('supported'),
      signal: controller.signal,
    },
    scope: { kind: 'modified' },
    units: [unitA],
  })
  assert.equal(cancelled.exitReason, 'cancelled')
  assert.deepEqual({ ...cancelled.skippedReasons }, { cancelled: 1 })

  // 4. Provider unavailable from evaluator failure (and readWorkingFile -> undefined fallback)
  const providerDown = await runModule.createCommentReviewReport({
    args: ['--send'],
    consentAccepted: true,
    git: () => '',
    maxUnits: 40,
    options: {
      cache: makeTempCache(t),
      evaluateJudgment: async () => ({ ok: false, status: 'unavailable' }),
      readWorkingFile: () => undefined,
    },
    scope: { kind: 'modified' },
    units: [unitA],
  })
  assert.equal(providerDown.exitReason, 'provider-unavailable')
  assert.deepEqual(
    { ...providerDown.skippedReasons },
    { 'provider-unavailable': 1 },
  )

  // 5. Budget exceeded
  const budgeted = await runModule.createCommentReviewReport({
    args: ['--send', '--budget', '1'],
    consentAccepted: true,
    git: () => '',
    maxUnits: 1,
    options: {
      cache: makeTempCache(t),
      evaluateJudgment: makeSuccessJudgment('supported'),
      readWorkingFile: () => '// A\nconst a = 1\n',
    },
    scope: { kind: 'modified' },
    units: [unitA, unitB],
  })
  assert.equal(budgeted.exitReason, 'budget')
  assert.equal(budgeted.evaluated, 1)
  assert.equal(budgeted.skipped, 1)
  assert.deepEqual({ ...budgeted.skippedReasons }, { budget: 1 })

  // 6. Partial (one evaluated, one malformed)
  let callCount = 0
  const partial = await runModule.createCommentReviewReport({
    args: ['--send'],
    consentAccepted: true,
    git: () => '',
    maxUnits: 40,
    options: {
      cache: makeTempCache(t),
      evaluateJudgment: async request => {
        callCount += 1
        if (callCount === 1) {
          return makeSuccessJudgment('supported')()
        }
        return {
          ok: true as const,
          answers: {},
          receipt: {
            attemptCount: 1,
            model: 'jev-1.13.0',
            profile: request.profile,
            usage: { inputTokens: 2, outputTokens: 1 },
          },
        }
      },
      readWorkingFile: () => '// A\nconst a = 1\n',
    },
    scope: { kind: 'modified' },
    units: [unitA, unitB],
  })
  assert.equal(partial.exitReason, 'partial')
  assert.equal(partial.evaluated, 1)
  assert.equal(partial.candidates.length, 1)
  assert.deepEqual({ ...partial.skippedReasons }, { 'malformed-response': 1 })

  // 7. Unavailable (multiple outcomes fail with same non-provider-unavailable reason)
  const unavailable = await runModule.createCommentReviewReport({
    args: ['--send'],
    consentAccepted: true,
    git: () => '',
    maxUnits: 40,
    options: {
      cache: makeTempCache(t),
      evaluateJudgment: async request => ({
        ok: true as const,
        answers: {},
        receipt: {
          attemptCount: 1,
          model: 'jev-1.13.0',
          profile: request.profile,
          usage: { inputTokens: 1, outputTokens: 1 },
        },
      }),
      readWorkingFile: () => '// A\nconst a = 1\n',
    },
    scope: { kind: 'modified' },
    units: [unitA, unitB],
  })
  assert.equal(unavailable.exitReason, 'unavailable')
  assert.deepEqual(
    { ...unavailable.skippedReasons },
    { 'malformed-response': 2 },
  )
})
