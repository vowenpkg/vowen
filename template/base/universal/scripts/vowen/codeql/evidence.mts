import crypto from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REPO_ROOT } from '../paths.mts'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { CODEQL_ACTION_SHA, CODEQL_CONFIG, sha256 } from './policy.mts'
import { isRecord, readJsonFile, sameKeys, writeJsonFile } from './policy.mts'
import { assertRegularSourceFile } from './policy.mts'
import { candidateTreeDigest, parseCodeqlBundle } from './apply.mts'
import type { CandidateBinding, CodeqlBundle } from './policy.mts'

interface SarifResult {
  readonly ruleId?: unknown | undefined
  readonly partialFingerprints?: unknown | undefined
  readonly locations?: unknown | undefined
}

interface Finding {
  readonly ruleId: string
  readonly path: string
  readonly startLine: number
  readonly lineHash?: string | undefined
}

export interface CodeqlReceipt {
  readonly schemaVersion: 1
  readonly repositoryId: number
  readonly alertNumber: number
  readonly baseCommit: string
  readonly candidateTreeSha256: string
  readonly workflowRunId: string
  readonly workflowRunAttempt: string
  readonly codeqlActionSha: string
  readonly configSha256: string
  readonly proposalSha256: string
  readonly downstreamAuditSha256: string
  readonly baselineDatabaseSha256: string
  readonly candidateDatabaseSha256: string
  readonly baselineSarifSha256: string
  readonly candidateSarifSha256: string
  readonly status: 'validated'
}

function sarifFindings(
  value: unknown,
  repositoryRoot: string,
  allowEmpty = false,
): Finding[] {
  if (
    !isRecord(value) ||
    value['version'] !== '2.1.0' ||
    !Array.isArray(value['runs'])
  ) {
    throw new Error('CodeQL SARIF has an invalid or unsupported schema.')
  }
  const findings: Finding[] = []
  for (const runValue of value['runs']) {
    findings.push(...parseSarifRun(runValue, repositoryRoot))
  }
  if (!allowEmpty && findings.length === 0) {
    throw new Error(
      'CodeQL SARIF has no results; empty output cannot prove a repair.',
    )
  }
  return findings
}

function parseSarifRun(value: unknown, repositoryRoot: string): Finding[] {
  if (!isRecord(value)) {
    throw new Error('CodeQL SARIF contains an invalid run.')
  }
  const tool = isRecord(value['tool']) ? value['tool'] : {}
  const driver = isRecord(tool['driver']) ? tool['driver'] : {}
  const invocations = value['invocations']
  const results = value['results']
  if (
    driver['name'] !== 'CodeQL' ||
    !Array.isArray(invocations) ||
    invocations.length === 0 ||
    invocations.some(
      invocation =>
        !isRecord(invocation) || invocation['executionSuccessful'] !== true,
    ) ||
    !Array.isArray(results)
  ) {
    throw new Error(
      'CodeQL SARIF run is incomplete or was not produced by CodeQL.',
    )
  }
  const findings: Finding[] = []
  for (let index = 0; index < results.length; index += 1) {
    findings.push(parseSarifResult(results[index], repositoryRoot))
  }
  return findings
}

function parseSarifResult(value: unknown, repositoryRoot: string): Finding {
  if (!isRecord(value) || typeof value['ruleId'] !== 'string') {
    throw new Error('CodeQL SARIF contains a malformed result.')
  }
  const locations = value['locations']
  if (!Array.isArray(locations) || locations.length === 0) {
    throw new Error('CodeQL SARIF result has no primary location.')
  }
  const location = locations[0]
  const physical =
    isRecord(location) && isRecord(location['physicalLocation'])
      ? location['physicalLocation']
      : {}
  const artifact = isRecord(physical['artifactLocation'])
    ? physical['artifactLocation']
    : {}
  const region = isRecord(physical['region']) ? physical['region'] : {}
  const uri = artifact['uri']
  const startLine = region['startLine']
  if (
    typeof uri !== 'string' ||
    !Number.isSafeInteger(startLine) ||
    Number(startLine) < 1
  ) {
    throw new Error('CodeQL SARIF result has an invalid source location.')
  }
  const fingerprints = isRecord(value['partialFingerprints'])
    ? value['partialFingerprints']
    : {}
  const lineHash = fingerprints['primaryLocationLineHash']
  return {
    ruleId: value['ruleId'],
    path: sarifPath(repositoryRoot, uri),
    startLine: Number(startLine),
    ...(typeof lineHash === 'string' ? { lineHash } : {}),
  }
}

function sarifPath(repositoryRoot: string, uri: string): string {
  let sourcePath = uri
  if (uri.startsWith('file:')) {
    sourcePath = path.relative(repositoryRoot, fileURLToPath(uri))
  } else {
    sourcePath = decodeURIComponent(uri)
  }
  sourcePath = normalizePath(sourcePath)
  if (
    sourcePath.startsWith('../') ||
    sourcePath === '..' ||
    path.isAbsolute(sourcePath) ||
    sourcePath.includes('\0')
  ) {
    throw new Error(
      `CodeQL SARIF path escapes the checked-out repository: ${uri}`,
    )
  }
  return sourcePath
}

function findingKey(finding: Finding): string {
  return JSON.stringify([
    finding.ruleId,
    finding.path,
    finding.startLine,
    finding.lineHash ?? '',
  ])
}

export async function validateSarifPair(
  repositoryRoot: string,
  bundle: CodeqlBundle,
  baselineFile: string,
  candidateFile: string,
): Promise<{
  readonly baselineSha256: string
  readonly candidateSha256: string
}> {
  const { 0: baselineBytes, 1: candidateBytes } = await Promise.all([
    readFile(baselineFile),
    readFile(candidateFile),
  ])
  const baseline = sarifFindings(
    JSON.parse(baselineBytes.toString('utf8')) as unknown,
    repositoryRoot,
  )
  const candidate = sarifFindings(
    JSON.parse(candidateBytes.toString('utf8')) as unknown,
    repositoryRoot,
    true,
  )
  const selected = bundle.alert
  if (
    !baseline.some(
      finding =>
        finding.ruleId === selected.ruleId && finding.path === selected.path,
    )
  ) {
    throw new Error(
      'The selected CodeQL alert is absent from the trusted baseline analysis.',
    )
  }
  if (
    candidate.some(
      finding =>
        finding.ruleId === selected.ruleId && finding.path === selected.path,
    )
  ) {
    throw new Error(
      'The selected CodeQL alert remains in the candidate analysis.',
    )
  }
  const existing = new Set(baseline.map(findingKey))
  const added = candidate.filter(finding => !existing.has(findingKey(finding)))
  if (added.length > 0) {
    throw new Error(
      `Candidate CodeQL analysis added ${added.length} finding(s).`,
    )
  }
  return {
    baselineSha256: crypto
      .createHash('sha256')
      .update(baselineBytes)
      .digest('hex'),
    candidateSha256: crypto
      .createHash('sha256')
      .update(candidateBytes)
      .digest('hex'),
  }
}

async function directoryDigest(directory: string): Promise<string> {
  const rootStat = await lstat(directory)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('CodeQL database evidence is not a regular directory.')
  }
  const entries: string[] = []
  async function visit(relativeDirectory: string): Promise<void> {
    const absoluteDirectory = path.join(directory, relativeDirectory)
    const names = (await readdir(absoluteDirectory)).toSorted()
    for (let index = 0; index < names.length; index += 1) {
      const name = names[index]!
      const relativePath = path.posix.join(relativeDirectory, name)
      const absolutePath = path.join(directory, relativePath)
      const stat = await lstat(absolutePath)
      if (stat.isSymbolicLink()) {
        throw new Error(
          `CodeQL database evidence contains a symlink: ${relativePath}`,
        )
      }
      if (stat.isDirectory()) {
        entries.push(`d\0${relativePath}\0`)
        await visit(relativePath)
      } else if (stat.isFile()) {
        const digest = sha256(await readFile(absolutePath))
        entries.push(`f\0${relativePath}\0${digest}\0`)
      } else {
        throw new Error(
          `CodeQL database evidence contains a special file: ${relativePath}`,
        )
      }
    }
  }
  await visit('')
  if (entries.length === 0) {
    throw new Error('CodeQL database evidence is empty.')
  }
  return sha256(entries.join(''))
}

export interface CodeqlReceiptInput {
  readonly bundleFile: string
  readonly candidateBindingFile: string
  readonly candidateSourceRoot: string
  readonly auditDigest: string
  readonly baselineDatabase: string
  readonly candidateDatabase: string
  readonly baselineSarif: string
  readonly candidateSarif: string
  readonly output: string
}

export async function createCodeqlReceipt(
  config: CodeqlReceiptInput,
): Promise<CodeqlReceipt> {
  const opts = { __proto__: null, ...config } as CodeqlReceiptInput
  const { 0: bundleValue, 1: candidateBindingValue } = await Promise.all([
    readJsonFile(opts.bundleFile),
    readJsonFile(opts.candidateBindingFile),
  ])
  if (!isRecord(candidateBindingValue)) {
    throw new Error('CodeQL receipt inputs have invalid object schemas.')
  }
  const bundle = parseCodeqlBundle(bundleValue)
  const binding = candidateBindingValue as unknown as CandidateBinding
  if (
    !sameKeys(candidateBindingValue, [
      'schemaVersion',
      'baseCommit',
      'path',
      'baseBlobSha',
      'candidateFileSha256',
      'candidateTreeSha256',
      'proposalSha256',
      'contextSha256',
    ]) ||
    binding.schemaVersion !== 1 ||
    binding.baseCommit !== bundle.sourceBinding.baseCommit ||
    binding.path !== bundle.alert.path ||
    binding.baseBlobSha !== bundle.sourceBinding.gitBlobSha ||
    binding.contextSha256 !== bundle.sourceBinding.contextSha256 ||
    !/^[a-f0-9]{64}$/u.test(binding.candidateFileSha256) ||
    !/^[a-f0-9]{64}$/u.test(binding.candidateTreeSha256) ||
    !/^[a-f0-9]{64}$/u.test(binding.proposalSha256) ||
    !/^[a-f0-9]{64}$/u.test(opts.auditDigest)
  ) {
    throw new Error(
      'Trusted CodeQL candidate or workflow audit binding is invalid.',
    )
  }
  const candidateSourcePath = await assertRegularSourceFile(
    opts.candidateSourceRoot,
    binding.path,
  )
  const candidateSource = await readFile(candidateSourcePath)
  if (
    sha256(candidateSource) !== binding.candidateFileSha256 ||
    candidateTreeDigest(
      REPO_ROOT,
      bundle.sourceBinding.baseCommit,
      binding.path,
      candidateSource,
    ) !== binding.candidateTreeSha256
  ) {
    throw new Error(
      'Candidate source artifact does not match its trusted tree binding.',
    )
  }
  const {
    0: baselineDatabaseSha256,
    1: candidateDatabaseSha256,
    2: sarif,
  } = await Promise.all([
    directoryDigest(opts.baselineDatabase),
    directoryDigest(opts.candidateDatabase),
    validateSarifPair(
      REPO_ROOT,
      bundle,
      opts.baselineSarif,
      opts.candidateSarif,
    ),
  ])
  const receipt: CodeqlReceipt = {
    schemaVersion: 1,
    repositoryId: bundle.repository.id,
    alertNumber: bundle.alert.number,
    baseCommit: bundle.sourceBinding.baseCommit,
    candidateTreeSha256: binding.candidateTreeSha256,
    workflowRunId: bundle.run.id,
    workflowRunAttempt: bundle.run.attempt,
    codeqlActionSha: CODEQL_ACTION_SHA,
    configSha256: sha256(CODEQL_CONFIG),
    proposalSha256: binding.proposalSha256,
    downstreamAuditSha256: opts.auditDigest,
    baselineDatabaseSha256,
    candidateDatabaseSha256,
    baselineSarifSha256: sarif.baselineSha256,
    candidateSarifSha256: sarif.candidateSha256,
    status: 'validated',
  }
  await writeJsonFile(opts.output, receipt)
  return receipt
}

export function parseCodeqlReceipt(value: unknown): CodeqlReceipt {
  const keys = [
    'schemaVersion',
    'repositoryId',
    'alertNumber',
    'baseCommit',
    'candidateTreeSha256',
    'workflowRunId',
    'workflowRunAttempt',
    'codeqlActionSha',
    'configSha256',
    'proposalSha256',
    'downstreamAuditSha256',
    'baselineDatabaseSha256',
    'candidateDatabaseSha256',
    'baselineSarifSha256',
    'candidateSarifSha256',
    'status',
  ]
  if (!isRecord(value) || !sameKeys(value, keys)) {
    throw new Error('Trusted CodeQL receipt has an invalid schema.')
  }
  if (
    value['schemaVersion'] !== 1 ||
    !Number.isSafeInteger(value['repositoryId']) ||
    !Number.isSafeInteger(value['alertNumber']) ||
    value['status'] !== 'validated' ||
    value['codeqlActionSha'] !== CODEQL_ACTION_SHA ||
    value['configSha256'] !== sha256(CODEQL_CONFIG) ||
    !/^[a-f0-9]{40}$/u.test(String(value['baseCommit'])) ||
    !/^\d+$/u.test(String(value['workflowRunId'])) ||
    !/^\d+$/u.test(String(value['workflowRunAttempt'])) ||
    [
      'candidateTreeSha256',
      'configSha256',
      'proposalSha256',
      'downstreamAuditSha256',
      'baselineDatabaseSha256',
      'candidateDatabaseSha256',
      'baselineSarifSha256',
      'candidateSarifSha256',
    ].some(key => !/^[a-f0-9]{64}$/u.test(String(value[key])))
  ) {
    throw new Error('Trusted CodeQL receipt failed its binding checks.')
  }
  return value as unknown as CodeqlReceipt
}
