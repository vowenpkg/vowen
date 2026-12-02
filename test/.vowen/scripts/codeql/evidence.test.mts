import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import type { CodeqlBundle } from '../../../../.vowen/scripts/codeql/policy.mts'
import {
  CODEQL_ACTION_SHA,
  CODEQL_CONFIG,
  gitBlobSha,
  makeSourceContext,
  sha256,
} from '../../../../.vowen/scripts/codeql/policy.mts'
import { candidateTreeDigest } from '../../../../.vowen/scripts/codeql/apply.mts'

interface EvidenceMockState {
  setRepoRoot: ((dir: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.codeqlEvidenceMocks')
const mockState: EvidenceMockState = {
  setRepoRoot: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:codeql-evidence-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.codeqlEvidenceMocks')]
          let repoRoot = ''
          state.setRepoRoot = next => {
            repoRoot = next
          }
          export { repoRoot as REPO_ROOT }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/codeql/evidence.mts') &&
      specifier === '../paths.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:codeql-evidence-paths',
      }
    }
    return nextResolve(specifier, context)
  },
})

const { createCodeqlReceipt, parseCodeqlReceipt, validateSarifPair } =
  await import('../../../../.vowen/scripts/codeql/evidence.mts')

test.after(() => {
  mockState.setRepoRoot = undefined
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createTempRepo(
  t: test.TestContext,
  files: Record<string, string>,
): { repoDir: string; commit: string } {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-evidence-repo-'))
  t.after(() => {
    mockState.setRepoRoot?.('')
    rmSync(repoDir, { recursive: true, force: true })
  })
  git(repoDir, 'init')
  git(repoDir, 'config', 'user.name', 'Test User')
  git(repoDir, 'config', 'user.email', 'test@example.com')
  git(repoDir, 'config', 'commit.gpgsign', 'false')
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    writeFileSync(absPath, content, 'utf8')
  }
  git(repoDir, 'add', '-A')
  git(repoDir, 'commit', '-m', 'init')
  const commit = git(repoDir, 'rev-parse', 'HEAD')
  return { repoDir, commit }
}

function makeBundle(
  commit: string,
  filePath: string,
  content: string,
  alertLine: number,
): CodeqlBundle {
  const buf = Buffer.from(content, 'utf8')
  const context = makeSourceContext(buf, alertLine)
  return {
    schemaVersion: 1,
    repository: {
      id: 99,
      fullName: 'owner/repo',
      defaultBranch: 'main',
    },
    run: {
      id: '2002',
      attempt: '1',
    },
    alert: {
      number: 11,
      ruleId: 'js/code-injection',
      path: filePath,
      startLine: alertLine,
      endLine: alertLine,
      message: 'Unsafe eval',
      ref: 'refs/heads/main',
    },
    sourceBinding: {
      schemaVersion: 1,
      baseCommit: commit,
      path: filePath,
      gitBlobSha: gitBlobSha(buf),
      fileSha256: sha256(buf),
      fileBytes: buf.byteLength,
      contextStartLine: context.startLine,
      contextEndLine: context.endLine,
      contextSha256: context.sha256,
    },
    modelInput: {
      alert: {
        message: 'Unsafe eval',
        path: filePath,
        ruleId: 'js/code-injection',
      },
      source: {
        content: context.content,
        sourceSha256: context.sha256,
        startLine: context.startLine,
      },
    },
  }
}

function makeSarif(
  results: unknown[],
  overrides: {
    version?: unknown
    runs?: unknown
    driverName?: unknown
    executionSuccessful?: unknown
  } = {},
): unknown {
  return {
    version: overrides.version ?? '2.1.0',
    runs: overrides.runs ?? [
      {
        tool: {
          driver: {
            name: overrides.driverName ?? 'CodeQL',
          },
        },
        invocations: [
          {
            executionSuccessful: overrides.executionSuccessful ?? true,
          },
        ],
        results,
      },
    ],
  }
}

function makeSarifResult(
  ruleId: string,
  uri: string,
  startLine: number,
  lineHash?: string,
): unknown {
  return {
    ruleId,
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri },
          region: { startLine },
        },
      },
    ],
    ...(lineHash !== undefined
      ? { partialFingerprints: { primaryLocationLineHash: lineHash } }
      : {}),
  }
}

test('validateSarifPair accepts valid repairs and file:// URIs', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codeql-sarif-ok-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repoDir = path.join(dir, 'repo')
  mkdirSync(path.join(repoDir, 'src'), { recursive: true })

  const bundle = makeBundle('a'.repeat(40), 'src/app.ts', 'const x = 1\n', 1)
  const baselineFile = path.join(dir, 'baseline.sarif')
  const candidateFile = path.join(dir, 'candidate.sarif')

  const fileUri = pathToFileURL(path.join(repoDir, 'src/app.ts')).href
  const baselinePayload = makeSarif([
    makeSarifResult('js/code-injection', fileUri, 1, 'hash1'),
    makeSarifResult('js/other-rule', 'src/other.ts', 5),
  ])
  const candidatePayload = makeSarif([
    makeSarifResult('js/other-rule', 'src/other.ts', 5),
  ])
  writeFileSync(baselineFile, JSON.stringify(baselinePayload), 'utf8')
  writeFileSync(candidateFile, JSON.stringify(candidatePayload), 'utf8')

  const result = await validateSarifPair(
    repoDir,
    bundle,
    baselineFile,
    candidateFile,
  )
  assert.equal(result.baselineSha256, sha256(readFileSync(baselineFile)))
  assert.equal(result.candidateSha256, sha256(readFileSync(candidateFile)))

  // Candidate with zero results is allowed when baseline alert is fixed
  writeFileSync(candidateFile, JSON.stringify(makeSarif([])), 'utf8')
  const emptyCandidate = await validateSarifPair(
    repoDir,
    bundle,
    baselineFile,
    candidateFile,
  )
  assert.equal(
    emptyCandidate.candidateSha256,
    sha256(readFileSync(candidateFile)),
  )
})

test('validateSarifPair rejects malformed SARIF schemas, runs, results, paths, and regressions', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codeql-sarif-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir, { recursive: true })

  const bundle = makeBundle('a'.repeat(40), 'src/app.ts', 'const x = 1\n', 1)
  const baselineFile = path.join(dir, 'baseline.sarif')
  const candidateFile = path.join(dir, 'candidate.sarif')
  const validBaseline = makeSarif([
    makeSarifResult('js/code-injection', 'src/app.ts', 1, 'h1'),
  ])
  const validCandidate = makeSarif([])

  const writePair = (baseline: unknown, candidate: unknown) => {
    writeFileSync(baselineFile, JSON.stringify(baseline), 'utf8')
    writeFileSync(candidateFile, JSON.stringify(candidate), 'utf8')
  }

  for (const badSchema of [
    null,
    { version: '2.0.0', runs: [] },
    { version: '2.1.0', runs: 'bad' },
  ]) {
    writePair(badSchema, validCandidate)
    await assert.rejects(
      () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
      /CodeQL SARIF has an invalid or unsupported schema\./,
    )
  }

  writePair({ version: '2.1.0', runs: ['bad-run'] }, validCandidate)
  await assert.rejects(
    () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
    /CodeQL SARIF contains an invalid run\./,
  )

  for (const badRun of [
    { tool: 'not-record', invocations: [], results: [] },
    { tool: { driver: 'not-record' }, invocations: [], results: [] },
    makeSarif([], { driverName: 'Semgrep' }),
    {
      tool: { driver: { name: 'CodeQL' } },
      invocations: [],
      results: [],
    },
    {
      tool: { driver: { name: 'CodeQL' } },
      invocations: 'bad',
      results: [],
    },
    {
      tool: { driver: { name: 'CodeQL' } },
      invocations: [null],
      results: [],
    },
    makeSarif([], { executionSuccessful: false }),
    {
      tool: { driver: { name: 'CodeQL' } },
      invocations: [{ executionSuccessful: true }],
      results: 'bad',
    },
  ]) {
    const payload = isSarifEnvelope(badRun)
      ? badRun
      : { version: '2.1.0', runs: [badRun] }
    writePair(payload, validCandidate)
    await assert.rejects(
      () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
      /CodeQL SARIF run is incomplete or was not produced by CodeQL\./,
    )
  }

  for (const badResult of [null, { ruleId: 123 }]) {
    writePair(makeSarif([badResult]), validCandidate)
    await assert.rejects(
      () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
      /CodeQL SARIF contains a malformed result\./,
    )
  }

  for (const noLocResult of [
    { ruleId: 'js/code-injection' },
    { ruleId: 'js/code-injection', locations: [] },
  ]) {
    writePair(makeSarif([noLocResult]), validCandidate)
    await assert.rejects(
      () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
      /CodeQL SARIF result has no primary location\./,
    )
  }

  for (const badLoc of [
    { ruleId: 'js/code-injection', locations: [null] },
    { ruleId: 'js/code-injection', locations: [{ physicalLocation: {} }] },
    {
      ruleId: 'js/code-injection',
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: 123 },
            region: { startLine: 1 },
          },
        },
      ],
    },
    {
      ruleId: 'js/code-injection',
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: 'src/app.ts' },
            region: { startLine: 0 },
          },
        },
      ],
    },
    {
      ruleId: 'js/code-injection',
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: 'src/app.ts' },
            region: { startLine: 1.5 },
          },
        },
      ],
    },
  ]) {
    writePair(makeSarif([badLoc]), validCandidate)
    await assert.rejects(
      () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
      /CodeQL SARIF result has an invalid source location\./,
    )
  }

  const outsideUri = pathToFileURL(path.join(dir, 'outside.ts')).href
  for (const escapingUri of [
    '../escape.ts',
    '..',
    '/etc/passwd',
    'src/bad%00.ts',
    outsideUri,
  ]) {
    writePair(
      makeSarif([makeSarifResult('js/code-injection', escapingUri, 1)]),
      validCandidate,
    )
    await assert.rejects(
      () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
      /CodeQL SARIF path escapes the checked-out repository:/,
    )
  }

  // Empty baseline is rejected
  writePair(makeSarif([]), validCandidate)
  await assert.rejects(
    () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
    /CodeQL SARIF has no results; empty output cannot prove a repair\./,
  )

  // Selected alert absent from baseline
  writePair(
    makeSarif([makeSarifResult('js/other-rule', 'src/app.ts', 1)]),
    validCandidate,
  )
  await assert.rejects(
    () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
    /The selected CodeQL alert is absent from the trusted baseline analysis\./,
  )

  // Selected alert remains in candidate
  writePair(validBaseline, validBaseline)
  await assert.rejects(
    () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
    /The selected CodeQL alert remains in the candidate analysis\./,
  )

  // Candidate added a new finding
  writePair(
    validBaseline,
    makeSarif([makeSarifResult('js/new-bug', 'src/app.ts', 2, 'h2')]),
  )
  await assert.rejects(
    () => validateSarifPair(repoDir, bundle, baselineFile, candidateFile),
    /Candidate CodeQL analysis added 1 finding\(s\)\./,
  )
})

function isSarifEnvelope(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'version' in value &&
    'runs' in value
  )
}

test('createCodeqlReceipt and parseCodeqlReceipt build and validate receipts', async t => {
  const baseContent = 'const a = 1\nconst b = eval(input)\n'
  const candidateContent = 'const a = 1\nconst b = safeParse(input)\n'
  const { repoDir, commit } = createTempRepo(t, { 'src/app.ts': baseContent })
  mockState.setRepoRoot?.(repoDir)

  const workDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-receipt-work-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  const bundle = makeBundle(commit, 'src/app.ts', baseContent, 2)
  const candidateRoot = path.join(workDir, 'candidate-src')
  mkdirSync(path.join(candidateRoot, 'src'), { recursive: true })
  writeFileSync(
    path.join(candidateRoot, 'src/app.ts'),
    candidateContent,
    'utf8',
  )

  const candidateBuf = Buffer.from(candidateContent, 'utf8')
  const candidateTreeSha256 = candidateTreeDigest(
    repoDir,
    commit,
    'src/app.ts',
    candidateBuf,
  )
  const proposalSha256 = sha256('proposal')
  const auditDigest = sha256('audit')

  const binding = {
    schemaVersion: 1,
    baseCommit: commit,
    path: 'src/app.ts',
    baseBlobSha: bundle.sourceBinding.gitBlobSha,
    candidateFileSha256: sha256(candidateBuf),
    candidateTreeSha256,
    proposalSha256,
    contextSha256: bundle.sourceBinding.contextSha256,
  }

  const bundleFile = path.join(workDir, 'bundle.json')
  const bindingFile = path.join(workDir, 'binding.json')
  const baselineDb = path.join(workDir, 'baseline-db')
  const candidateDb = path.join(workDir, 'candidate-db')
  const baselineSarif = path.join(workDir, 'baseline.sarif')
  const candidateSarif = path.join(workDir, 'candidate.sarif')
  const outputFile = path.join(workDir, 'receipt.json')

  mkdirSync(path.join(baselineDb, 'nested'), { recursive: true })
  writeFileSync(path.join(baselineDb, 'a.txt'), 'base-a', 'utf8')
  writeFileSync(path.join(baselineDb, 'nested/b.txt'), 'base-b', 'utf8')

  mkdirSync(path.join(candidateDb, 'nested'), { recursive: true })
  writeFileSync(path.join(candidateDb, 'a.txt'), 'cand-a', 'utf8')
  writeFileSync(path.join(candidateDb, 'nested/b.txt'), 'cand-b', 'utf8')

  writeFileSync(bundleFile, JSON.stringify(bundle), 'utf8')
  writeFileSync(bindingFile, JSON.stringify(binding), 'utf8')
  writeFileSync(
    baselineSarif,
    JSON.stringify(
      makeSarif([makeSarifResult('js/code-injection', 'src/app.ts', 2, 'h1')]),
    ),
    'utf8',
  )
  writeFileSync(candidateSarif, JSON.stringify(makeSarif([])), 'utf8')

  const receipt = await createCodeqlReceipt({
    bundleFile,
    candidateBindingFile: bindingFile,
    candidateSourceRoot: candidateRoot,
    auditDigest,
    baselineDatabase: baselineDb,
    candidateDatabase: candidateDb,
    baselineSarif,
    candidateSarif,
    output: outputFile,
  })

  assert.equal(receipt.schemaVersion, 1)
  assert.equal(receipt.repositoryId, 99)
  assert.equal(receipt.alertNumber, 11)
  assert.equal(receipt.baseCommit, commit)
  assert.equal(receipt.candidateTreeSha256, candidateTreeSha256)
  assert.equal(receipt.workflowRunId, '2002')
  assert.equal(receipt.workflowRunAttempt, '1')
  assert.equal(receipt.codeqlActionSha, CODEQL_ACTION_SHA)
  assert.equal(receipt.configSha256, sha256(CODEQL_CONFIG))
  assert.equal(receipt.proposalSha256, proposalSha256)
  assert.equal(receipt.downstreamAuditSha256, auditDigest)
  assert.equal(receipt.status, 'validated')
  assert.equal(statSync(outputFile).mode & 0o777, 0o600)

  const parsed = parseCodeqlReceipt(
    JSON.parse(readFileSync(outputFile, 'utf8')),
  )
  assert.deepEqual(parsed, receipt)
})

test('createCodeqlReceipt rejects invalid bindings, tampered source, and invalid database directories', async t => {
  const baseContent = 'const a = 1\nconst b = eval(input)\n'
  const candidateContent = 'const a = 1\nconst b = safeParse(input)\n'
  const { repoDir, commit } = createTempRepo(t, { 'src/app.ts': baseContent })
  mockState.setRepoRoot?.(repoDir)

  const workDir = mkdtempSync(path.join(os.tmpdir(), 'codeql-receipt-err-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  const bundle = makeBundle(commit, 'src/app.ts', baseContent, 2)
  const candidateRoot = path.join(workDir, 'candidate-src')
  mkdirSync(path.join(candidateRoot, 'src'), { recursive: true })
  writeFileSync(
    path.join(candidateRoot, 'src/app.ts'),
    candidateContent,
    'utf8',
  )

  const candidateBuf = Buffer.from(candidateContent, 'utf8')
  const validBinding = {
    schemaVersion: 1,
    baseCommit: commit,
    path: 'src/app.ts',
    baseBlobSha: bundle.sourceBinding.gitBlobSha,
    candidateFileSha256: sha256(candidateBuf),
    candidateTreeSha256: candidateTreeDigest(
      repoDir,
      commit,
      'src/app.ts',
      candidateBuf,
    ),
    proposalSha256: sha256('proposal'),
    contextSha256: bundle.sourceBinding.contextSha256,
  }

  const bundleFile = path.join(workDir, 'bundle.json')
  const bindingFile = path.join(workDir, 'binding.json')
  const baselineDb = path.join(workDir, 'baseline-db')
  const candidateDb = path.join(workDir, 'candidate-db')
  const baselineSarif = path.join(workDir, 'baseline.sarif')
  const candidateSarif = path.join(workDir, 'candidate.sarif')
  const outputFile = path.join(workDir, 'receipt.json')

  mkdirSync(baselineDb, { recursive: true })
  mkdirSync(candidateDb, { recursive: true })
  writeFileSync(path.join(baselineDb, 'db.txt'), 'base', 'utf8')
  writeFileSync(path.join(candidateDb, 'db.txt'), 'cand', 'utf8')
  writeFileSync(bundleFile, JSON.stringify(bundle), 'utf8')
  writeFileSync(
    baselineSarif,
    JSON.stringify(
      makeSarif([makeSarifResult('js/code-injection', 'src/app.ts', 2)]),
    ),
    'utf8',
  )
  writeFileSync(candidateSarif, JSON.stringify(makeSarif([])), 'utf8')

  const validAudit = sha256('audit')
  const runReceipt = (auditDigest = validAudit, dbOverride = baselineDb) =>
    createCodeqlReceipt({
      bundleFile,
      candidateBindingFile: bindingFile,
      candidateSourceRoot: candidateRoot,
      auditDigest,
      baselineDatabase: dbOverride,
      candidateDatabase: candidateDb,
      baselineSarif,
      candidateSarif,
      output: outputFile,
    })

  // Non-object candidate binding
  writeFileSync(bindingFile, JSON.stringify(['not-object']), 'utf8')
  await assert.rejects(
    () => runReceipt(),
    /CodeQL receipt inputs have invalid object schemas\./,
  )

  // Invalid candidate binding fields or auditDigest
  const badBindings: Array<{
    binding: Record<string, unknown>
    audit?: string
  }> = [
    { binding: { ...validBinding, extra: 1 } },
    { binding: { ...validBinding, schemaVersion: 2 } },
    { binding: { ...validBinding, baseCommit: 'b'.repeat(40) } },
    { binding: { ...validBinding, path: 'src/other.ts' } },
    { binding: { ...validBinding, baseBlobSha: 'b'.repeat(40) } },
    { binding: { ...validBinding, contextSha256: 'b'.repeat(64) } },
    { binding: { ...validBinding, candidateFileSha256: 'bad' } },
    { binding: { ...validBinding, candidateTreeSha256: 'bad' } },
    { binding: { ...validBinding, proposalSha256: 'bad' } },
    { binding: validBinding, audit: 'bad-audit' },
  ]
  for (const item of badBindings) {
    writeFileSync(bindingFile, JSON.stringify(item.binding), 'utf8')
    await assert.rejects(
      () => runReceipt(item.audit ?? validAudit),
      /Trusted CodeQL candidate or workflow audit binding is invalid\./,
    )
  }

  // Tampered candidateFileSha256 or candidateTreeSha256
  writeFileSync(
    bindingFile,
    JSON.stringify({ ...validBinding, candidateFileSha256: 'f'.repeat(64) }),
    'utf8',
  )
  await assert.rejects(
    () => runReceipt(),
    /Candidate source artifact does not match its trusted tree binding\./,
  )

  writeFileSync(
    bindingFile,
    JSON.stringify({ ...validBinding, candidateTreeSha256: 'f'.repeat(64) }),
    'utf8',
  )
  await assert.rejects(
    () => runReceipt(),
    /Candidate source artifact does not match its trusted tree binding\./,
  )

  // Restore valid binding for database directory checks
  writeFileSync(bindingFile, JSON.stringify(validBinding), 'utf8')

  const notADir = path.join(workDir, 'not-a-dir')
  writeFileSync(notADir, 'file', 'utf8')
  await assert.rejects(
    () => runReceipt(validAudit, notADir),
    /CodeQL database evidence is not a regular directory\./,
  )

  const symlinkRoot = path.join(workDir, 'symlink-db')
  symlinkSync(baselineDb, symlinkRoot)
  await assert.rejects(
    () => runReceipt(validAudit, symlinkRoot),
    /CodeQL database evidence is not a regular directory\./,
  )

  const emptyDb = path.join(workDir, 'empty-db')
  mkdirSync(emptyDb)
  await assert.rejects(
    () => runReceipt(validAudit, emptyDb),
    /CodeQL database evidence is empty\./,
  )

  const symInnerDb = path.join(workDir, 'sym-inner-db')
  mkdirSync(symInnerDb)
  symlinkSync(notADir, path.join(symInnerDb, 'link'))
  await assert.rejects(
    () => runReceipt(validAudit, symInnerDb),
    /CodeQL database evidence contains a symlink: link/,
  )

  const fifoDb = path.join(workDir, 'fifo-db')
  mkdirSync(fifoDb)
  execFileSync('mkfifo', [path.join(fifoDb, 'pipe')])
  await assert.rejects(
    () => runReceipt(validAudit, fifoDb),
    /CodeQL database evidence contains a special file: pipe/,
  )
})

test('parseCodeqlReceipt rejects invalid schemas and failed binding checks', () => {
  const valid = {
    schemaVersion: 1,
    repositoryId: 99,
    alertNumber: 11,
    baseCommit: 'a'.repeat(40),
    candidateTreeSha256: 'b'.repeat(64),
    workflowRunId: '10',
    workflowRunAttempt: '1',
    codeqlActionSha: CODEQL_ACTION_SHA,
    configSha256: sha256(CODEQL_CONFIG),
    proposalSha256: 'c'.repeat(64),
    downstreamAuditSha256: 'd'.repeat(64),
    baselineDatabaseSha256: 'e'.repeat(64),
    candidateDatabaseSha256: 'f'.repeat(64),
    baselineSarifSha256: '0'.repeat(64),
    candidateSarifSha256: '1'.repeat(64),
    status: 'validated',
  }

  assert.throws(
    () => parseCodeqlReceipt(null),
    /Trusted CodeQL receipt has an invalid schema\./,
  )
  assert.throws(
    () => parseCodeqlReceipt({ ...valid, extra: 1 }),
    /Trusted CodeQL receipt has an invalid schema\./,
  )

  const mutations: Array<Record<string, unknown>> = [
    { ...valid, schemaVersion: 2 },
    { ...valid, repositoryId: 1.5 },
    { ...valid, alertNumber: '11' },
    { ...valid, status: 'pending' },
    { ...valid, codeqlActionSha: '0'.repeat(40) },
    { ...valid, configSha256: '0'.repeat(64) },
    { ...valid, baseCommit: 'xyz' },
    { ...valid, workflowRunId: 'abc' },
    { ...valid, workflowRunAttempt: 'abc' },
    { ...valid, candidateTreeSha256: 'bad' },
    { ...valid, proposalSha256: 'bad' },
    { ...valid, downstreamAuditSha256: 'bad' },
    { ...valid, baselineDatabaseSha256: 'bad' },
    { ...valid, candidateDatabaseSha256: 'bad' },
    { ...valid, baselineSarifSha256: 'bad' },
    { ...valid, candidateSarifSha256: 'bad' },
  ]
  for (const mutated of mutations) {
    assert.throws(
      () => parseCodeqlReceipt(mutated),
      /Trusted CodeQL receipt failed its binding checks\./,
    )
  }
})
