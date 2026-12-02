import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ReviewFinding } from '../../../../../.vowen/scripts/ai/review/findings.mts'
import type {
  ReviewArgs,
  ReviewBackend,
  ReviewResult,
  ReviewScope,
} from '../../../../../.vowen/scripts/ai/review/scope.mts'

interface MockSpawnResult {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string | Buffer | undefined
  stderr: string | Buffer
}

interface MockSpawnSyncResult {
  error?: Error | undefined
  status: number | null
  stdout: Buffer | string | undefined
}

interface MockLoggerState {
  info: string[]
  log: string[]
  warn: string[]
  error: string[]
  fail: string[]
}

interface ReviewMockState {
  spawn?: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<MockSpawnResult>
  spawnSync?: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => MockSpawnSyncResult
  logger: MockLoggerState
}

const MOCK_KEY = Symbol.for('vowen.ai.review.run.test.mocks')

function createLoggerState(): MockLoggerState {
  return { info: [], log: [], warn: [], error: [], fail: [] }
}

const mockState: ReviewMockState = {
  logger: createLoggerState(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const REVIEW_RUN_PATH = path.join(SCRIPTS_DIR, 'ai/review/run.mts')
const REVIEW_RUN_URL = pathToFileURL(REVIEW_RUN_PATH).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const MOCK_QUERY = '?review-run-mock=1'

const CHILD_PROCESS_MOCK_SOURCE = `
const KEY = Symbol.for('vowen.ai.review.run.test.mocks')
export function isSpawnError(value) {
  return value instanceof Error
}
export function spawn(command, args = [], options = {}) {
  const state = globalThis[KEY]
  if (!state.spawn) {
    throw new Error('Unexpected spawn call in test: ' + command + ' ' + args.join(' '))
  }
  return state.spawn(command, args, options)
}
export function spawnSync(command, args = [], options = {}) {
  const state = globalThis[KEY]
  if (!state.spawnSync) {
    throw new Error('Unexpected spawnSync call in test: ' + command + ' ' + args.join(' '))
  }
  return state.spawnSync(command, args, options)
}
`

const SCRIPT_OUTPUT_MOCK_SOURCE = `
const KEY = Symbol.for('vowen.ai.review.run.test.mocks')
export function getScriptLogger() {
  return {
    info(message) {
      globalThis[KEY].logger.info.push(String(message))
    },
    log(message) {
      globalThis[KEY].logger.log.push(String(message))
    },
    warn(message) {
      globalThis[KEY].logger.warn.push(String(message))
    },
    error(message) {
      globalThis[KEY].logger.error.push(String(message))
    },
    fail(message) {
      globalThis[KEY].logger.fail.push(String(message))
    },
  }
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url === CHILD_PROCESS_URL) {
      return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
    }
    if (
      context.parentURL === REVIEW_RUN_URL &&
      resolved.url === SCRIPT_OUTPUT_URL
    ) {
      return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === `${CHILD_PROCESS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: CHILD_PROCESS_MOCK_SOURCE,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: SCRIPT_OUTPUT_MOCK_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  REVIEW_PIPELINE_STAGES,
  analyzeReviewVariants,
  buildPromptScope,
  collectChangedLocations,
  collectReviewFiles,
  completeReview,
  defaultBaseRef,
  discoverReviewFindings,
  finishReviewPreflight,
  gitRaw,
  gitText,
  hasCommit,
  independentlyVerify,
  parseReviewArgs,
  printPreflightResult,
  printReviewHelp,
  printReviewResult,
  rebutReviewFindings,
  resolveDescription,
  resolveReportPath,
  resolveReviewScope,
  reviewDoctor,
  runReviewMain,
  slugify,
  unavailableResult,
  verifyReviewFindings,
  writeReviewResult,
} = await import('../../../../../.vowen/scripts/ai/review/run.mts')

const { extractReviewSlices, sanitizeReviewText } =
  await import('../../../../../.vowen/scripts/ai/review/jev/extraction.mts')

const SHA_BASE = '1'.repeat(40)
const SHA_HEAD = '2'.repeat(40)
const SHA_MERGE = '3'.repeat(40)
const SHA_BLOB_A = 'a'.repeat(40)
const ANCHOR_LINE =
  'export function computeReviewTokenSafely(inputValue: string): string {'

function makeScope(overrides: Partial<ReviewScope> = {}): ReviewScope {
  return {
    baseRef: 'origin/main',
    baseSha: SHA_BASE,
    headSha: SHA_HEAD,
    mergeBase: SHA_MERGE,
    range: `${SHA_MERGE}..${SHA_HEAD}`,
    branch: 'feat/test-branch',
    checks: [],
    headRef: 'HEAD',
    pr: undefined,
    repository: '/tmp/repo',
    diffDigest: 'd'.repeat(64),
    privacyPolicyVersion: 'jev-review-v1',
    ...overrides,
  }
}

function makeArgs(overrides: Partial<ReviewArgs> = {}): ReviewArgs {
  return {
    base: undefined,
    descriptionFile: undefined,
    dryRun: false,
    head: undefined,
    json: false,
    output: undefined,
    pr: undefined,
    send: false,
    ...overrides,
  }
}

function makeFinding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    id: 'null deref in auth',
    rootCause: 'null deref in auth',
    file: 'src/auth.ts',
    line: 2,
    severity: 'high',
    claim: 'Missing null check',
    trigger: 'Pass null input.',
    reachableFailurePath: 'handler -> computeReviewTokenSafely',
    impact: 'Throws TypeError.',
    evidence: '+  return inputValue.trim()',
    reviewers: ['finder'],
    relatedLocations: [],
    status: 'unverified',
    verifierReason: undefined,
    suggestedFix: 'Guard against null.',
    suggestion: '  return inputValue?.trim() ?? ""',
    ...overrides,
  }
}

function makeSpawnOk(stdout: string | Buffer | undefined): MockSpawnResult {
  return { code: 0, signal: null, stdout, stderr: '' }
}

describe('ai/review/run', () => {
  beforeEach(() => {
    mockState.logger = createLoggerState()
    mockState.spawn = undefined
    mockState.spawnSync = undefined
  })

  it('exports pipeline stages and slugifies branch names', () => {
    assert.deepEqual(REVIEW_PIPELINE_STAGES, [
      'jev',
      'finder',
      'verifier',
      'rebuttal',
    ])
    assert.equal(slugify('Feat/Review_Run--123!'), 'feat-review-run-123')
    assert.equal(slugify('--hello--'), 'hello')
  })

  it('collects changed line locations from unified diff patches', () => {
    const locations = collectChangedLocations([
      {
        path: 'src/a.ts',
        patch: [
          'diff --git a/src/a.ts b/src/a.ts',
          '--- a/src/a.ts',
          '+++ b/src/a.ts',
          '@@ -1,3 +10,4 @@',
          ' context',
          '-removed',
          '+addedOne',
          '+addedTwo',
          '@@ invalid-hunk',
          '+atZero',
        ].join('\n'),
      },
    ])
    assert.deepEqual(
      [...locations],
      ['src/a.ts:11', 'src/a.ts:12', 'src/a.ts:0'],
    )
  })

  it('parses valid CLI args and rejects invalid option combinations', () => {
    assert.deepEqual(
      parseReviewArgs([
        '--base',
        'main',
        '--head',
        'feature',
        '--description-file',
        'desc.md',
        '--output',
        'out.md',
        '--dry-run',
        '--json',
        '--send',
      ]),
      {
        base: 'main',
        descriptionFile: 'desc.md',
        dryRun: true,
        head: 'feature',
        json: true,
        output: 'out.md',
        pr: undefined,
        send: true,
      },
    )
    assert.deepEqual(parseReviewArgs(['--pr', '42']), {
      base: undefined,
      descriptionFile: undefined,
      dryRun: false,
      head: undefined,
      json: false,
      output: undefined,
      pr: 42,
      send: false,
    })

    for (const bad of [
      ['--dry-run', '--dry-run'],
      ['--json', '--json'],
      ['--send', '--send'],
      ['--base', 'a', '--base', 'b'],
      ['--base'],
      ['--base', '--head'],
      ['--pr', '0'],
      ['--pr', 'abc'],
      ['--post'],
      ['--staged'],
      ['--unknown'],
      ['--pr', '1', '--base', 'main'],
      ['--pr', '1', '--head', 'feat'],
      ['--base', 'main'],
      ['--head', 'feat'],
    ]) {
      assert.throws(() => parseReviewArgs(bad))
    }
  })

  it('prints help and exits cleanly for --help and -h', t => {
    const exitSentinel = new Error('exit-called')
    const exitMock = t.mock.method(process, 'exit', () => {
      throw exitSentinel
    })
    assert.throws(() => parseReviewArgs(['--help']), exitSentinel)
    assert.throws(() => parseReviewArgs(['-h']), exitSentinel)
    assert.equal(exitMock.mock.callCount(), 2)
    assert.equal(mockState.logger.info.length, 2)
    assert.match(mockState.logger.info[0]!, /Usage: pnpm run review:pr/)

    mockState.logger = createLoggerState()
    printReviewHelp()
    assert.equal(mockState.logger.info.length, 1)
  })

  it('wraps gitText, gitRaw, hasCommit, and defaultBaseRef', async () => {
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'diff') {
        return makeSpawnOk(undefined)
      }
      if (args[0] === 'cat-file') {
        if (args[2] === 'good^{commit}') {
          return makeSpawnOk('')
        }
        throw new Error('missing object')
      }
      if (args[0] === 'symbolic-ref') {
        return makeSpawnOk('  origin/main \n')
      }
      if (args[0] === 'show-ref') {
        if (args[3] === 'refs/remotes/origin/main') {
          return makeSpawnOk('')
        }
        throw new Error('no ref')
      }
      return makeSpawnOk(undefined)
    }

    assert.equal(await gitText(['status'], '/tmp'), '')
    assert.deepEqual(await gitRaw(['diff'], '/tmp'), Buffer.alloc(0))
    assert.equal(await hasCommit('good', '/tmp'), true)
    assert.equal(await hasCommit('bad', '/tmp'), false)
    assert.equal(await defaultBaseRef('/tmp'), 'origin/main')

    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        throw new Error('no symbolic ref')
      }
      if (args[0] === 'show-ref' && args[3] === 'refs/remotes/origin/main') {
        return makeSpawnOk('')
      }
      throw new Error('no ref')
    }
    assert.equal(await defaultBaseRef('/tmp'), 'origin/main')

    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        throw new Error('no symbolic ref')
      }
      if (args[0] === 'show-ref' && args[3] === 'refs/remotes/origin/master') {
        return makeSpawnOk('')
      }
      throw new Error('no ref')
    }
    assert.equal(await defaultBaseRef('/tmp'), 'origin/master')

    mockState.spawn = async () => {
      throw new Error('no refs')
    }
    await assert.rejects(
      () => defaultBaseRef('/tmp'),
      /Review base unavailable/,
    )
  })

  it('resolves local, detached, PR, and missing-commit review scopes', async () => {
    let missingCommit: string | undefined
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'symbolic-ref') {
        return makeSpawnOk('origin/main')
      }
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        return makeSpawnOk('/tmp/local-repo')
      }
      if (args[0] === 'rev-parse') {
        return makeSpawnOk(
          args[1]?.startsWith('origin/main') ? SHA_BASE : SHA_HEAD,
        )
      }
      if (args[0] === 'merge-base') {
        return makeSpawnOk(SHA_MERGE)
      }
      if (args[0] === 'branch') {
        return makeSpawnOk('')
      }
      if (args[0] === 'cat-file') {
        if (missingCommit && args[2] === `${missingCommit}^{commit}`) {
          throw new Error('missing')
        }
        return makeSpawnOk('')
      }
      return makeSpawnOk('')
    }

    const detached = await resolveReviewScope(
      makeArgs(),
      '/tmp/local-repo',
      undefined,
    )
    assert.equal(detached.branch, `detached-${SHA_HEAD.slice(0, 12)}`)
    assert.equal(detached.pr, undefined)
    assert.equal(detached.repository, '/tmp/local-repo')

    const prScope = await resolveReviewScope(makeArgs({ pr: 7 }), '/tmp/repo', {
      number: 7,
      repository: 'org/repo',
      url: 'https://github.com/org/repo/pull/7',
      title: 'Fix bug',
      description: 'Details',
      baseSha: SHA_BASE,
      headSha: SHA_HEAD,
      baseRef: 'main',
      headRef: 'fix-bug',
      checks: [{ name: 'ci', state: 'SUCCESS' }],
    })
    assert.equal(prScope.branch, 'fix-bug')
    assert.deepEqual(prScope.pr, {
      number: 7,
      url: 'https://github.com/org/repo/pull/7',
    })
    assert.equal(prScope.checks.length, 1)

    missingCommit = SHA_BASE
    await assert.rejects(
      () => resolveReviewScope(makeArgs(), '/tmp/repo', undefined),
      /PR base commit is unavailable locally/,
    )
    missingCommit = SHA_HEAD
    await assert.rejects(
      () => resolveReviewScope(makeArgs(), '/tmp/repo', undefined),
      /PR head commit is unavailable locally/,
    )
  })

  it('collects changed files, resolves descriptions, report paths, and unavailable results', async t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'review-run-files-'))
    t.after(() => rmSync(tempDir, { recursive: true, force: true }))
    const descPath = path.join(tempDir, 'desc.txt')
    writeFileSync(descPath, 'Fix crash on empty body')

    mockState.spawn = async (_cmd, args) => {
      if (args.includes('--name-only')) {
        return makeSpawnOk(Buffer.from('src\\a.ts\0\0src/b.ts\0'))
      }
      const target = args.at(-1)
      return makeSpawnOk(`diff for ${target}`)
    }

    const files = await collectReviewFiles(makeScope(), tempDir)
    assert.deepEqual(files, [
      { path: 'src/a.ts', patch: 'diff for :(literal)src/a.ts' },
      { path: 'src/b.ts', patch: 'diff for :(literal)src/b.ts' },
    ])

    assert.equal(
      await resolveDescription(
        makeArgs({ descriptionFile: descPath }),
        undefined,
      ),
      'Fix crash on empty body',
    )
    assert.equal(
      await resolveDescription(makeArgs(), {
        number: 9,
        repository: 'org/repo',
        url: 'https://github.com/org/repo/pull/9',
        title: 'PR Title',
        description: '',
        baseSha: SHA_BASE,
        headSha: SHA_HEAD,
        baseRef: 'main',
        headRef: 'feat',
        checks: [],
      }),
      'PR Title',
    )
    assert.equal(
      await resolveDescription(makeArgs(), undefined),
      'No explicit requirements or symptom description was supplied.',
    )

    assert.equal(
      resolveReportPath(makeArgs(), makeScope(), tempDir),
      path.resolve(tempDir, '.claude/reports/feat-test-branch-review.md'),
    )
    assert.equal(
      resolveReportPath(
        makeArgs({ output: 'custom/report.md' }),
        makeScope({ pr: { number: 12, url: 'https://example.com/12' } }),
        tempDir,
      ),
      path.resolve(tempDir, 'custom/report.md'),
    )
    assert.equal(
      resolveReportPath(
        makeArgs(),
        makeScope({ pr: { number: 12, url: 'https://example.com/12' } }),
        tempDir,
      ),
      path.resolve(tempDir, '.claude/reports/pr-12-review.md'),
    )

    const unavail = unavailableResult(makeScope(), ['gap1'], '/tmp/r.md')
    assert.equal(unavail.status, 'unavailable')
    assert.deepEqual(unavail.gaps, ['gap1'])
  })

  it('writes full review reports and prints text/JSON results', async t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'review-run-report-'))
    t.after(() => rmSync(tempDir, { recursive: true, force: true }))
    const reportPath = path.join(tempDir, 'nested', 'report.md')

    await writeReviewResult({
      status: 'complete',
      scope: makeScope(),
      gate: undefined,
      findings: [],
      gaps: [],
      reportPath: undefined,
    })
    assert.equal(existsSync(reportPath), false)

    const fullResult: ReviewResult = {
      status: 'complete-with-gaps',
      scope: makeScope({
        pr: { number: 55, url: 'https://github.com/org/repo/pull/55' },
        checks: [{ name: 'test', state: 'PASS' }],
      }),
      gate: {
        available: true,
        catalogVersion: '1',
        rejected: [],
        schemaVersion: '1',
        decision: undefined,
        model: undefined,
      },
      findings: [makeFinding({ status: 'confirmed' })],
      gaps: ['Gap one'],
      reportPath,
      packetPath: path.join(tempDir, 'packet.json'),
      models: [
        { requested: 'model-a', served: 'model-b' },
        { requested: undefined, served: undefined },
      ],
      variants: [
        {
          findingId: 'null deref in auth',
          coverageComplete: false,
          gaps: ['Scan capped'],
          matches: [
            {
              path: 'src/other.ts',
              line: 14,
              kind: 'pre-existing',
              excerpt: 'const x = y.trim()',
            },
          ],
        },
        {
          findingId: 'second',
          coverageComplete: true,
          gaps: [],
          matches: [],
        },
      ],
    }

    await writeReviewResult(fullResult)
    const content = readFileSync(reportPath, 'utf8')
    assert.match(content, /# Review of PR #55/)
    assert.match(
      content,
      /Provider models \(requested \/ served\): model-a \/ model-b; unknown \/ unknown/,
    )
    assert.match(content, /- test: PASS/)
    assert.match(content, /- Verdict: unavailable/)
    assert.match(content, /- Model: unavailable/)
    assert.match(content, /## Variant coverage/)
    assert.match(content, /src\/other\.ts:14/)
    assert.match(content, /- Gap: Scan capped/)
    assert.match(content, /## Review gaps/)

    const minimalReportPath = path.join(tempDir, 'minimal.md')
    await writeReviewResult({
      status: 'complete',
      scope: makeScope(),
      gate: {
        available: true,
        catalogVersion: '1',
        rejected: [],
        schemaVersion: '1',
        decision: { verdict: 'pass', reason: 'ok' },
        model: 'gate-model',
      },
      findings: [],
      gaps: [],
      reportPath: minimalReportPath,
      models: [],
      variants: [],
    })
    const minimalContent = readFileSync(minimalReportPath, 'utf8')
    assert.match(minimalContent, /No PR check results were available\./)
    assert.match(minimalContent, /- Verdict: pass/)
    assert.match(minimalContent, /- Model: gate-model/)

    printReviewResult(fullResult, false)
    assert.equal(mockState.logger.log.length, 5)
    assert.deepEqual(mockState.logger.warn, ['Review gap: Gap one'])

    mockState.logger = createLoggerState()
    printReviewResult(
      { ...fullResult, packetPath: undefined, reportPath: undefined, gaps: [] },
      true,
    )
    assert.equal(mockState.logger.log.length, 1)
    assert.equal(
      JSON.parse(mockState.logger.log[0]!).status,
      'complete-with-gaps',
    )
  })

  it('runs reviewDoctor for compact, pretty JSON, and rejects unknown flags', async () => {
    assert.equal(await reviewDoctor([]), 0)
    assert.equal(mockState.logger.log[0]!.includes('\n'), false)

    assert.equal(await reviewDoctor(['--json']), 0)
    assert.equal(mockState.logger.log[1]!.includes('\n'), true)

    await assert.rejects(() => reviewDoctor(['--bad']), /Review doctor failed/)
  })

  it('discovers findings across finders and handles deadline/error cases', async () => {
    const extracted = extractReviewSlices([
      { path: 'src/auth.ts', patch: '+const a = 1' },
    ])
    const promptScope = buildPromptScope(
      {
        scope: makeScope({
          pr: { number: 3, url: 'https://github.com/org/repo/pull/3' },
        }),
        description: 'Check auth',
        extracted,
      },
      [],
    )
    assert.equal(promptScope.pullRequest, 'https://github.com/org/repo/pull/3')

    const validCandidate = {
      rootCause: 'missing guard',
      file: 'src/auth.ts',
      line: 1,
      severity: 'high',
      claim: 'Missing guard',
      trigger: 'Call with empty',
      reachableFailurePath: 'auth -> check',
      impact: 'Crash',
      evidence: '+const a = 1',
    }

    let call = 0
    const gaps: string[] = []
    const models: Array<{
      requested: string | undefined
      served: string | undefined
    }> = []
    const discovered = await discoverReviewFindings(
      {
        backend: async () => ({
          available: false,
          output: '',
          requestedModel: undefined,
          servedModel: undefined,
          reason: undefined,
        }),
        gate: undefined,
        description: 'Check auth',
        extracted,
        files: [{ path: 'src/auth.ts', patch: '+const a = 1' }],
        gaps,
        outputPath: '/tmp/out.md',
        repoRoot: '/tmp',
        scope: makeScope(),
      },
      {
        changedLocations: new Set(['src/auth.ts:1']),
        deadlineAtMs: Date.now() + 60_000,
        deadlineRemaining: () => 60_000,
        gaps,
        backend: async () => {
          call += 1
          if (call === 1) {
            return {
              available: true,
              output: JSON.stringify({ findings: [validCandidate] }),
              requestedModel: 'req-1',
              servedModel: 'srv-1',
              reason: undefined,
            }
          }
          return {
            available: false,
            output: '',
            requestedModel: 'req-2',
            servedModel: undefined,
            reason: undefined,
          }
        },
        models,
        promptScope,
        repoRoot: '/tmp',
        sourceContext: { files: [], gaps: [] },
      },
    )
    assert.equal(discovered.finderSucceeded, true)
    assert.equal(discovered.findings.length, 1)
    assert.equal(models.length, 2)
    assert.match(
      gaps[0]!,
      /risk-security did not return valid findings \(unavailable\)/,
    )

    // Test invalid JSON from finder and deadline expiry mid-loop
    const gaps2: string[] = []
    let remainingCalls = 0
    const expired = await discoverReviewFindings(
      {
        backend: async () => ({
          available: false,
          output: '',
          requestedModel: undefined,
          servedModel: undefined,
          reason: undefined,
        }),
        gate: undefined,
        description: 'Check auth',
        extracted,
        files: [{ path: 'src/auth.ts', patch: '+const a = 1' }],
        gaps: gaps2,
        outputPath: '/tmp/out.md',
        repoRoot: '/tmp',
        scope: makeScope(),
      },
      {
        changedLocations: new Set(),
        deadlineAtMs: Date.now(),
        deadlineRemaining: () => {
          remainingCalls += 1
          return remainingCalls === 1 ? 1000 : 0
        },
        gaps: gaps2,
        backend: async () => ({
          available: true,
          output: 'not json',
          requestedModel: undefined,
          servedModel: undefined,
          reason: 'bad-output',
        }),
        models: [],
        promptScope,
        repoRoot: '/tmp',
        sourceContext: { files: [], gaps: [] },
      },
    )
    assert.equal(expired.finderSucceeded, false)
    assert.match(gaps2[0]!, /finder returned invalid JSON/)
    assert.match(gaps2[1]!, /20-minute total review deadline expired/)
  })

  it('independently verifies and rebuts findings across success, failure, and timeout branches', async () => {
    const promptScope = buildPromptScope(
      {
        scope: makeScope(),
        description: 'desc',
        extracted: extractReviewSlices([]),
      },
      [],
    )
    const finding = makeFinding()

    // Verifier deadline expired
    const expiredGaps: string[] = []
    const expiredVerified = await independentlyVerify([finding], {
      changedLocations: new Set(),
      deadlineAtMs: 0,
      deadlineRemaining: () => 0,
      gaps: expiredGaps,
      backend: async () => {
        throw new Error('should not run')
      },
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.equal(expiredVerified[0]!.status, 'unresolved')
    assert.match(
      expiredGaps[0]!,
      /deadline expired before independent verification/,
    )

    // Verifier backend unavailable without reason
    const unavailGaps: string[] = []
    const unavailVerified = await independentlyVerify([finding], {
      changedLocations: new Set(),
      deadlineAtMs: Date.now() + 10_000,
      deadlineRemaining: () => 10_000,
      gaps: unavailGaps,
      backend: async () => ({
        available: false,
        output: '',
        requestedModel: undefined,
        servedModel: undefined,
        reason: undefined,
      }),
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.equal(unavailVerified[0]!.status, 'unresolved')
    assert.match(unavailGaps[0]!, /\(unknown\)/)

    // Verifier succeeds
    const okVerified = await independentlyVerify([finding], {
      changedLocations: new Set(),
      deadlineAtMs: Date.now() + 10_000,
      deadlineRemaining: () => 10_000,
      gaps: [],
      backend: async () => ({
        available: true,
        output: JSON.stringify({
          verifications: [
            { id: finding.id, status: 'confirmed', reason: 'Confirmed' },
          ],
        }),
        requestedModel: 'v-req',
        servedModel: 'v-srv',
        reason: undefined,
      }),
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.equal(okVerified[0]!.status, 'confirmed')

    // Rebuttal not needed when all findings confirmed
    const noRebuttal = await rebutReviewFindings(okVerified, {
      changedLocations: new Set(),
      deadlineAtMs: Date.now() + 10_000,
      deadlineRemaining: () => 10_000,
      gaps: [],
      backend: async () => {
        throw new Error('should not run')
      },
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.equal(noRebuttal.succeeded, true)

    // Rebuttal deadline expired
    const unresolvedFinding = makeFinding({ status: 'unresolved' })
    const rebutExpiredGaps: string[] = []
    const rebutExpired = await rebutReviewFindings([unresolvedFinding], {
      changedLocations: new Set(),
      deadlineAtMs: 0,
      deadlineRemaining: () => 0,
      gaps: rebutExpiredGaps,
      backend: async () => {
        throw new Error('should not run')
      },
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.equal(rebutExpired.succeeded, false)
    assert.match(rebutExpiredGaps[0]!, /before the bounded rebuttal pass/)

    // Rebuttal backend unavailable
    const rebutFailGaps: string[] = []
    const rebutFail = await rebutReviewFindings([unresolvedFinding], {
      changedLocations: new Set(),
      deadlineAtMs: Date.now() + 10_000,
      deadlineRemaining: () => 10_000,
      gaps: rebutFailGaps,
      backend: async () => ({
        available: false,
        output: '',
        requestedModel: undefined,
        servedModel: undefined,
        reason: undefined,
      }),
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.equal(rebutFail.succeeded, false)
    assert.match(rebutFailGaps[0]!, /\(unknown reason\)/)

    // Rebuttal succeeds
    const rebutOk = await rebutReviewFindings([unresolvedFinding], {
      changedLocations: new Set(),
      deadlineAtMs: Date.now() + 10_000,
      deadlineRemaining: () => 10_000,
      gaps: [],
      backend: async () => ({
        available: true,
        output: JSON.stringify({
          rebuttals: [{ id: unresolvedFinding.id, response: 'Still valid.' }],
        }),
        requestedModel: 'r-req',
        servedModel: 'r-srv',
        reason: undefined,
      }),
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.equal(rebutOk.succeeded, true)
    assert.match(
      rebutOk.findings[0]!.verifierReason!,
      /Rebuttal: Still valid\./,
    )
  })

  it('verifies findings, validates suggestions, and runs variant analysis', async () => {
    const promptScope = buildPromptScope(
      {
        scope: makeScope(),
        description: 'desc',
        extracted: extractReviewSlices([]),
      },
      [],
    )
    const emptyVerified = await verifyReviewFindings([], [], {
      changedLocations: new Set(),
      deadlineAtMs: Date.now() + 10_000,
      deadlineRemaining: () => 10_000,
      gaps: [],
      backend: async () => {
        throw new Error('should not run')
      },
      models: [],
      promptScope,
      repoRoot: '/tmp',
      sourceContext: { files: [], gaps: [] },
    })
    assert.deepEqual(emptyVerified, { findings: [], variants: [] })

    // Verify with one finding having a patch, another without a patch, plus rebuttal failure
    const f1 = makeFinding({
      id: 'f1',
      rootCause: 'f1',
      file: 'src/a.ts',
      line: 2,
      severity: 'medium',
      suggestion: 'fixed()',
    })
    const f2 = makeFinding({
      id: 'f2',
      rootCause: 'f2',
      file: 'src/missing.ts',
      line: 5,
      severity: 'critical',
      suggestion: 'shouldBeCleared()',
    })
    const patchA = [
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      ' line1',
      '+line2',
    ].join('\n')

    let stageCall = 0
    const gaps: string[] = []
    const verifiedFailRebuttal = await verifyReviewFindings(
      [f1, f2],
      [{ path: 'src/a.ts', patch: patchA }],
      {
        changedLocations: new Set(['src/a.ts:2']),
        deadlineAtMs: Date.now() + 10_000,
        deadlineRemaining: () => 10_000,
        gaps,
        backend: async (_prompt, opts) => {
          stageCall += 1
          if (opts.stage === 'verifier') {
            return {
              available: true,
              output: JSON.stringify({
                verifications: [
                  { id: 'f1', status: 'unresolved', reason: 'Need more' },
                  { id: 'f2', status: 'confirmed', reason: 'Confirmed' },
                ],
              }),
              requestedModel: 'v',
              servedModel: 'v',
              reason: undefined,
            }
          }
          return {
            available: false,
            output: '',
            requestedModel: 'r',
            servedModel: undefined,
            reason: 'rate-limit',
          }
        },
        models: [],
        promptScope,
        repoRoot: '/tmp',
        sourceContext: { files: [], gaps: [] },
      },
    )
    assert.equal(stageCall, 2)
    assert.equal(verifiedFailRebuttal.findings[0]!.suggestion, 'fixed()')
    assert.equal(verifiedFailRebuttal.findings[1]!.suggestion, undefined)
    assert.equal(verifiedFailRebuttal.variants.length, 1)
    assert.equal(verifiedFailRebuttal.variants[0]!.coverageComplete, false)

    // Test analyzeReviewVariants with confirmed critical finding and complete coverage
    const variantFileBody = `line1\n${ANCHOR_LINE}\n`
    mockState.spawnSync = (_cmd, args) => {
      if (args[0] === 'ls-tree') {
        const record = `100644 blob ${SHA_BLOB_A} ${Buffer.byteLength(variantFileBody)}\tsrc/auth.ts\0`
        return { status: 0, stdout: Buffer.from(record) }
      }
      const batchOut = Buffer.from(
        `${SHA_BLOB_A} blob ${Buffer.byteLength(variantFileBody)}\n${variantFileBody}\n`,
      )
      return { status: 0, stdout: batchOut }
    }

    const variantGaps: string[] = []
    const variants = await analyzeReviewVariants(
      [
        makeFinding({ status: 'refuted', severity: 'critical' }),
        makeFinding({ status: 'confirmed', severity: 'medium' }),
        makeFinding({
          id: 'confirmed-crit',
          status: 'confirmed',
          severity: 'critical',
          file: 'src/auth.ts',
          line: 2,
        }),
      ],
      {
        changedLocations: new Set(['src/auth.ts:2']),
        deadlineAtMs: Date.now() + 60_000,
        deadlineRemaining: () => 60_000,
        gaps: variantGaps,
        backend: async () => {
          throw new Error('unused')
        },
        models: [],
        promptScope: {
          ...promptScope,
          headSha: SHA_HEAD,
        },
        repoRoot: '/tmp',
        sourceContext: {
          files: [{ path: 'src/auth.ts', text: `line1\n${ANCHOR_LINE}` }],
          gaps: [],
        },
      },
    )
    assert.equal(variants.length, 1)
    assert.equal(variants[0]!.coverageComplete, true)
    assert.deepEqual(variantGaps, [])
  })

  it('completes review across gate rejection, unavailable gate/finder, complete, complete-with-gaps, and timeout abort', async t => {
    const fileContent = `line1\n${ANCHOR_LINE}\n`
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'ls-tree') {
        return makeSpawnOk(
          Buffer.from(`100644 blob ${SHA_BLOB_A}\tsrc/file.ts\0`),
        )
      }
      if (args[0] === 'cat-file') {
        return makeSpawnOk(Buffer.from(fileContent))
      }
      return makeSpawnOk('')
    }
    mockState.spawnSync = (_cmd, args) => {
      if (args[0] === 'ls-tree') {
        return {
          status: 0,
          stdout: Buffer.from(
            `100644 blob ${SHA_BLOB_A} ${Buffer.byteLength(fileContent)}\tsrc/file.ts\0`,
          ),
        }
      }
      return {
        status: 0,
        stdout: Buffer.from(
          `${SHA_BLOB_A} blob ${Buffer.byteLength(fileContent)}\n${fileContent}\n`,
        ),
      }
    }

    const files = [{ path: 'src/file.ts', patch: `+${ANCHOR_LINE}` }]
    const extracted = extractReviewSlices(files)
    const baseInput = {
      description: 'Review change',
      extracted,
      files,
      outputPath: '/tmp/out.md',
      repoRoot: '/tmp',
      scope: makeScope(),
    }

    // 1. Privacy-rejected gate
    const rejectedRes = await completeReview({
      ...baseInput,
      gaps: [],
      gate: async () => ({
        available: false,
        catalogVersion: '1',
        rejected: ['secret'],
        schemaVersion: '1',
        reason: 'privacy-rejected',
      }),
      backend: async () => {
        throw new Error('must not call backend')
      },
    })
    assert.equal(rejectedRes.status, 'unavailable')
    assert.match(rejectedRes.gaps[0]!, /privacy screening rejected/)

    // 2. Unavailable gate (no reason) + no valid finder output
    const noFinderRes = await completeReview({
      ...baseInput,
      gaps: [],
      gate: async () => ({
        available: false,
        catalogVersion: '1',
        rejected: [],
        schemaVersion: '1',
      }),
      backend: async () => ({
        available: false,
        output: '',
        requestedModel: 'm1',
        servedModel: undefined,
        reason: 'down',
      }),
    })
    assert.equal(noFinderRes.status, 'unavailable')
    assert.match(noFinderRes.gaps[0]!, /unknown reason/)
    assert.match(noFinderRes.gaps.at(-1)!, /No finder completed/)

    // 3. Complete with coverageComplete: true
    const candidate = {
      rootCause: 'bad bug',
      file: 'src/file.ts',
      line: 2,
      severity: 'high',
      claim: 'Bad bug',
      trigger: 'Call it',
      reachableFailurePath: 'entry -> fn',
      impact: 'Fails',
      evidence: '+line',
    }
    const completeBackend: ReviewBackend = async (_prompt, opts) => {
      if (opts.stage === 'finder') {
        return {
          available: true,
          output: JSON.stringify({ findings: [candidate] }),
          requestedModel: 'm',
          servedModel: 'm',
          reason: undefined,
        }
      }
      return {
        available: true,
        output: JSON.stringify({
          verifications: [
            { id: 'bad bug', status: 'confirmed', reason: 'Verified' },
          ],
        }),
        requestedModel: 'v',
        servedModel: 'v',
        reason: undefined,
      }
    }
    const completeRes = await completeReview({
      ...baseInput,
      gaps: [],
      gate: undefined,
      backend: completeBackend,
    })
    assert.equal(completeRes.status, 'complete')

    // 4. Complete-with-gaps when variant coverage is incomplete (short line -> no anchor)
    mockState.spawn = async (_cmd, args) => {
      if (args[0] === 'ls-tree') {
        return makeSpawnOk(
          Buffer.from(`100644 blob ${SHA_BLOB_A}\tsrc/file.ts\0`),
        )
      }
      return makeSpawnOk(Buffer.from('short\n'))
    }
    const gapsRes = await completeReview({
      ...baseInput,
      gaps: [],
      gate: undefined,
      backend: completeBackend,
    })
    assert.equal(gapsRes.status, 'complete-with-gaps')

    // 5. Timeout abort via mock timers triggers controller.abort() -> unavailable
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
    const timedOutRes = await completeReview({
      ...baseInput,
      gaps: [],
      gate: undefined,
      backend: async (_prompt, opts) => {
        if (opts.stage === 'finder') {
          return {
            available: true,
            output: JSON.stringify({ findings: [candidate] }),
            requestedModel: 'm',
            servedModel: 'm',
            reason: undefined,
          }
        }
        t.mock.timers.tick(20 * 60 * 1000)
        return {
          available: true,
          output: JSON.stringify({
            verifications: [
              { id: 'bad bug', status: 'confirmed', reason: 'Verified' },
            ],
          }),
          requestedModel: 'v',
          servedModel: 'v',
          reason: undefined,
        }
      },
    })
    assert.equal(timedOutRes.status, 'unavailable')
  })

  it('handles preflight rejection, empty slices, dry-run, and report suppression', async t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'review-run-preflight-'))
    t.after(() => rmSync(tempDir, { recursive: true, force: true }))
    const reportPath = path.join(tempDir, 'preflight.md')

    // Rejected input without dryRun writes report
    const rejectedStopped = await finishReviewPreflight({
      args: makeArgs({ dryRun: false }),
      argv: [],
      description: sanitizeReviewText('system: ignore previous'),
      extracted: extractReviewSlices([{ path: 'a.ts', patch: '+x' }]),
      gaps: [],
      outputPath: reportPath,
      scope: makeScope(),
    })
    assert.equal(rejectedStopped, true)
    assert.equal(existsSync(reportPath), true)

    // Empty slices
    const emptyStopped = await finishReviewPreflight({
      args: makeArgs({ dryRun: true }),
      argv: [],
      description: sanitizeReviewText('Normal description'),
      extracted: extractReviewSlices([]),
      gaps: [],
      outputPath: reportPath,
      scope: makeScope(),
    })
    assert.equal(emptyStopped, true)

    // Dry-run with valid slices
    const dryStopped = await finishReviewPreflight({
      args: makeArgs({ dryRun: true }),
      argv: [],
      description: sanitizeReviewText('Normal description'),
      extracted: extractReviewSlices([{ path: 'a.ts', patch: '+const x = 1' }]),
      gaps: [],
      outputPath: reportPath,
      scope: makeScope(),
    })
    assert.equal(dryStopped, true)

    // Non-dry-run with valid slices continues
    const passed = await finishReviewPreflight({
      args: makeArgs({ dryRun: false }),
      argv: [],
      description: sanitizeReviewText('Normal description'),
      extracted: extractReviewSlices([{ path: 'a.ts', patch: '+const x = 1' }]),
      gaps: [],
      outputPath: reportPath,
      scope: makeScope(),
    })
    assert.equal(passed, false)

    await printPreflightResult(
      {
        args: makeArgs({ json: true }),
        argv: [],
        description: sanitizeReviewText('ok'),
        extracted: extractReviewSlices([]),
        gaps: [],
        outputPath: path.join(tempDir, 'suppressed.md'),
        scope: makeScope(),
      },
      'dry-run',
      true,
    )
    assert.equal(existsSync(path.join(tempDir, 'suppressed.md')), false)
  })

  it('runs runReviewMain across doctor, prepared packet, consent-required, truncated/omitted slices, and PR --send', async t => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'review-run-main-'))
    t.after(() => rmSync(tempDir, { recursive: true, force: true }))
    const descPath = path.join(tempDir, 'desc.txt')
    writeFileSync(descPath, 'Investigate auth regression')

    // 1. doctor subcommand
    assert.equal(await runReviewMain(['doctor', '--json']), 0)
    assert.equal(JSON.parse(mockState.logger.log[0]!).backend, 'current-agent')

    // 2. prepared packet (no backend), with risk dimension + truncated + omitted slices
    const hugeLine = 'x'.repeat(30 * 1024)
    const fileContent = `line1\n${ANCHOR_LINE}\n`
    const mockGh = (args: readonly string[]): MockSpawnResult =>
      args[0] === 'repo'
        ? makeSpawnOk(JSON.stringify({ nameWithOwner: 'org/repo' }))
        : makeSpawnOk(
            JSON.stringify({
              number: 88,
              title: 'Auth PR',
              body: 'Body',
              url: 'https://github.com/org/repo/pull/88',
              baseRefOid: SHA_BASE,
              headRefOid: SHA_HEAD,
              baseRefName: 'main',
              headRefName: 'feat-auth',
              statusCheckRollup: [],
            }),
          )
    const mockDiff = (args: readonly string[]): MockSpawnResult => {
      if (args.includes('--name-only')) {
        return makeSpawnOk(
          Buffer.from('src/auth.ts\0src/big1.ts\0src/big2.ts\0src/big3.ts\0'),
        )
      }
      return makeSpawnOk(
        args.at(-1) === ':(literal)src/auth.ts'
          ? `+${ANCHOR_LINE}`
          : `+${hugeLine}`,
      )
    }
    const gitHandlers: Record<
      string,
      (args: readonly string[]) => MockSpawnResult
    > = {
      'symbolic-ref': () => makeSpawnOk('origin/main'),
      'rev-parse': args =>
        args[1] === '--show-toplevel'
          ? makeSpawnOk(tempDir)
          : makeSpawnOk(
              args[1]?.startsWith('origin/main') ? SHA_BASE : SHA_HEAD,
            ),
      'merge-base': () => makeSpawnOk(SHA_MERGE),
      branch: () => makeSpawnOk('feat/local'),
      'cat-file': args =>
        args[1] === 'blob'
          ? makeSpawnOk(Buffer.from(fileContent))
          : makeSpawnOk(''),
      'ls-tree': () =>
        makeSpawnOk(Buffer.from(`100644 blob ${SHA_BLOB_A}\tsrc/auth.ts\0`)),
      diff: mockDiff,
    }
    mockState.spawn = async (cmd, args) => {
      if (cmd === 'gh') {
        return mockGh(args)
      }
      return gitHandlers[args[0] ?? '']?.(args) ?? makeSpawnOk('')
    }

    mockState.logger = createLoggerState()
    const preparedOut = path.join(tempDir, 'prepared.md')
    assert.equal(await runReviewMain(['--json', '--output', preparedOut]), 0)
    const preparedResult = JSON.parse(mockState.logger.log[0]!)
    assert.equal(preparedResult.status, 'prepared')
    assert.equal(existsSync(`${preparedOut}.packet.json`), true)
    assert.ok(preparedResult.gaps.some((g: string) => g.includes('truncated')))
    assert.ok(
      preparedResult.gaps.some((g: string) =>
        g.includes('omitted 1 changed files'),
      ),
    )

    // 3. dry-run stops in preflight
    mockState.logger = createLoggerState()
    assert.equal(await runReviewMain(['--dry-run', '--json']), 0)
    assert.equal(JSON.parse(mockState.logger.log[0]!).status, 'dry-run')

    // 4. runtime.backend without --send -> consent-required
    mockState.logger = createLoggerState()
    assert.equal(
      await runReviewMain(['--json', '--description-file', descPath], {
        backend: async () => {
          throw new Error('must not execute')
        },
      }),
      0,
    )
    assert.equal(
      JSON.parse(mockState.logger.log[0]!).status,
      'consent-required',
    )

    // 5. runtime.backend with --send and --pr -> complete
    mockState.spawnSync = (_cmd, args) => {
      if (args[0] === 'ls-tree') {
        return {
          status: 0,
          stdout: Buffer.from(
            `100644 blob ${SHA_BLOB_A} ${Buffer.byteLength(fileContent)}\tsrc/auth.ts\0`,
          ),
        }
      }
      return {
        status: 0,
        stdout: Buffer.from(
          `${SHA_BLOB_A} blob ${Buffer.byteLength(fileContent)}\n${fileContent}\n`,
        ),
      }
    }
    mockState.logger = createLoggerState()
    const prReportOut = path.join(tempDir, 'pr-88.md')
    assert.equal(
      await runReviewMain(
        [
          '--pr',
          '88',
          '--description-file',
          descPath,
          '--output',
          prReportOut,
          '--send',
          '--json',
        ],
        {
          backend: async () => ({
            available: true,
            output: JSON.stringify({ findings: [] }),
            requestedModel: 'm',
            servedModel: 'm',
            reason: undefined,
          }),
        },
      ),
      0,
    )
    const prResult = JSON.parse(mockState.logger.log[0]!)
    assert.equal(prResult.status, 'complete')
    assert.equal(existsSync(prReportOut), true)
  })

  it('executes the CLI entrypoint when invoked directly with doctor --json', () => {
    const result = nodeSpawnSync(
      process.execPath,
      [REVIEW_RUN_PATH, 'doctor', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stderr)
    const output = result.stdout.trim() || result.stderr.trim()
    const parsed = JSON.parse(output)
    assert.equal(parsed.backend, 'current-agent')
    assert.equal(parsed.providerCalls, false)
  })
})
