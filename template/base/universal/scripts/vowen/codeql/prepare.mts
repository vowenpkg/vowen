import path from 'node:path'
import { appendFile, readFile } from 'node:fs/promises'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { httpRequest } from '@fleet/lib-stable/http-request'
import type { CodeqlBundle } from './policy.mts'
import {
  assertCleanSource,
  assertCommit,
  gitBlobSha,
  gitText,
  isRecord,
  makeSourceContext,
  readBoundBlob,
  sha256,
  sourcePathIsAllowed,
  writeJsonFile,
} from './policy.mts'

interface CodeqlAlert {
  number?: unknown | undefined
  state?: unknown | undefined
  fixed_at?: unknown | undefined
  dismissed_at?: unknown | undefined
  rule?: unknown | undefined
  most_recent_instance?: unknown | undefined
}

function requiredEnv(name: string): string {
  const value = getEnvValue(name)
  if (!value) {
    throw new Error(
      `Missing required GitHub Actions environment value: ${name}`,
    )
  }
  return value
}

function apiHeaders(token: string): HeadersInit {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  }
}

async function apiGet<T>(url: URL, token: string): Promise<T> {
  const response = await httpRequest(url.toString(), {
    headers: apiHeaders(token),
    timeout: 15_000,
  })
  if (!response.ok) {
    throw new Error(
      `GitHub CodeQL API request failed. Where: ${url.pathname}. Saw: HTTP ${response.status}; wanted: HTTP 200. Fix: verify workflow-token permissions and alert state.`,
    )
  }
  return (await response.json()) as T
}

async function listOpenAlerts(
  apiUrl: string,
  repository: string,
  ref: string,
  token: string,
): Promise<CodeqlAlert[]> {
  const alerts: CodeqlAlert[] = []
  let page = 1
  while (page <= 10) {
    const url = new URL(
      `repos/${repository}/code-scanning/alerts`,
      apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`,
    )
    url.searchParams.set('state', 'open')
    url.searchParams.set('ref', ref)
    url.searchParams.set('tool_name', 'CodeQL')
    url.searchParams.set('per_page', '100')
    url.searchParams.set('page', String(page))
    const values = await apiGet<unknown>(url, token)
    if (!Array.isArray(values)) {
      throw new Error('GitHub CodeQL alerts response is not an array.')
    }
    alerts.push(...(values as CodeqlAlert[]))
    if (values.length < 100) {
      return alerts
    }
    page += 1
  }
  throw new Error('CodeQL alert list exceeded the 1000-alert scan limit.')
}

function alertNumber(alert: CodeqlAlert): number {
  return typeof alert.number === 'number' &&
    Number.isSafeInteger(alert.number) &&
    alert.number > 0
    ? Number(alert.number)
    : 0
}

function severityRank(alert: CodeqlAlert): number {
  const rule = isRecord(alert.rule) ? alert.rule : {}
  const severity = rule['security_severity_level']
  return severity === 'critical'
    ? 0
    : severity === 'high'
      ? 1
      : severity === 'medium'
        ? 2
        : severity === 'low'
          ? 3
          : 4
}

function supportedCodeqlPath(repoPath: string): boolean {
  return /\.(?:cjs|js|jsx|mjs|ts|tsx)$/u.test(repoPath)
}

function alertParts(alert: CodeqlAlert): {
  number: number
  ruleId: string
  path: string
  startLine: number
  endLine: number
  message: string
  helpText: string | undefined
  ref: string
} {
  const rule = isRecord(alert.rule) ? alert.rule : {}
  const instance = isRecord(alert.most_recent_instance)
    ? alert.most_recent_instance
    : {}
  const number = alertNumber(alert)
  const ruleId = rule['id']
  const {
    path: repoPath,
    startLine,
    endLine,
  } = parseAlertLocation(instance['location'])
  const message = parseAlertMessage(instance['message'], rule['description'])
  const ref = instance['ref']
  assertAlertIsOpen(alert, number)
  assertRuleId(ruleId)
  assertAlertRef(ref)
  assertAlertMessage(message)
  const rawHelp = rule['help']
  const helpText = typeof rawHelp === 'string' ? rawHelp : undefined
  if (helpText !== undefined && Buffer.byteLength(helpText) > 8192) {
    throw new Error('CodeQL rule help text exceeds the ODAI input limit.')
  }
  return {
    number,
    ruleId,
    path: repoPath,
    startLine: Number(startLine),
    endLine: Number(endLine ?? startLine),
    message,
    helpText,
    ref,
  }
}

function parseAlertLocation(value: unknown): {
  path: string
  startLine: number
  endLine: number
} {
  const location = isRecord(value) ? value : {}
  const repositoryPath = location['path']
  const startLine = location['start_line']
  const endLine = location['end_line'] ?? startLine
  if (
    typeof repositoryPath !== 'string' ||
    !sourcePathIsAllowed(repositoryPath) ||
    !supportedCodeqlPath(repositoryPath) ||
    !Number.isSafeInteger(startLine) ||
    Number(startLine) < 1 ||
    !Number.isSafeInteger(endLine) ||
    Number(endLine) < Number(startLine)
  ) {
    throw new Error(
      'CodeQL alert location is invalid or outside supported scope.',
    )
  }
  return {
    path: repositoryPath,
    startLine: Number(startLine),
    endLine: Number(endLine),
  }
}

function parseAlertMessage(message: unknown, fallback: unknown): string {
  if (isRecord(message) && typeof message['text'] === 'string') {
    return message['text']
  }
  return typeof fallback === 'string' ? fallback : ''
}

function assertAlertIsOpen(alert: CodeqlAlert, number: number): void {
  if (
    alert.state !== 'open' ||
    alert.fixed_at != null ||
    alert.dismissed_at != null ||
    number === 0
  ) {
    throw new Error('CodeQL alert is no longer open or has an invalid number.')
  }
}

function assertRuleId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new Error('CodeQL alert rule ID is invalid.')
  }
}

function assertAlertRef(value: unknown): asserts value is string {
  if (typeof value !== 'string') {
    throw new Error('CodeQL alert ref is invalid.')
  }
}

function assertAlertMessage(value: string): void {
  if (value.length === 0 || Buffer.byteLength(value) > 4096) {
    throw new Error('CodeQL alert message is empty or exceeds its size limit.')
  }
}

async function branchExists(
  apiUrl: string,
  repository: string,
  branch: string,
  token: string,
): Promise<boolean> {
  const url = new URL(
    `repos/${repository}/git/ref/heads/${encodeURIComponent(branch)}`,
    apiUrl.endsWith('/') ? apiUrl : `${apiUrl}/`,
  )
  const response = await httpRequest(url.toString(), {
    headers: apiHeaders(token),
    timeout: 15_000,
  })
  if (response.status === 404) {
    return false
  }
  if (response.status !== 200) {
    throw new Error(
      `Cannot verify the existing CodeQL repair branch. Saw: HTTP ${response.status}; wanted: HTTP 200 or 404. Fix: check repository read permissions and retry.`,
    )
  }
  return true
}

export async function prepareCodeqlBundle(
  repositoryRoot: string,
  config: {
    readonly alertNumber?: number | undefined
    readonly output: string
  },
): Promise<{
  readonly status: 'prepared' | 'skip'
  readonly bundle?: CodeqlBundle | undefined
}> {
  const opts = { __proto__: null, ...config } as typeof config
  const repository = requiredEnv('GITHUB_REPOSITORY')
  const repositoryId = Number(requiredEnv('GITHUB_REPOSITORY_ID'))
  const defaultBranch = requiredEnv('DEFAULT_BRANCH')
  const eventRef = requiredEnv('GITHUB_REF')
  const eventSha = requiredEnv('GITHUB_SHA')
  const runId = requiredEnv('GITHUB_RUN_ID')
  const runAttempt = requiredEnv('GITHUB_RUN_ATTEMPT')
  const token = requiredEnv('GITHUB_TOKEN')
  const apiUrl = getEnvValue('GITHUB_API_URL') ?? 'https://api.github.com'
  const defaultRef = `refs/heads/${defaultBranch}`
  assertCapturedDefaultRun({
    repository,
    repositoryId,
    defaultBranch,
    eventRef,
    defaultRef,
    eventSha,
    runId,
    runAttempt,
  })
  assertCommit(repositoryRoot, eventSha)
  assertCleanSource(repositoryRoot)
  const alerts = await listOpenAlerts(apiUrl, repository, defaultRef, token)
  const requestedNumber = opts.alertNumber
  const selected = alerts
    .filter(
      alert =>
        requestedNumber === undefined || alertNumber(alert) === requestedNumber,
    )
    .filter(alert => {
      const instance = isRecord(alert.most_recent_instance)
        ? alert.most_recent_instance
        : {}
      return instance['ref'] === defaultRef
    })
    .toSorted(
      (left, right) =>
        severityRank(left) - severityRank(right) ||
        alertNumber(left) - alertNumber(right),
    )[0]
  if (!selected) {
    if (requestedNumber !== undefined) {
      throw new Error(
        `Open CodeQL alert ${requestedNumber} was not found on the default branch.`,
      )
    }
    await writeJsonFile(opts.output, { schemaVersion: 1, status: 'skip' })
    return { status: 'skip' }
  }
  const alert = alertParts(selected)
  const normalizedAlertPath = normalizePath(alert.path)
  const branch = `codeql-autofix-${alert.number}`
  if (await branchExists(apiUrl, repository, branch, token)) {
    await writeJsonFile(opts.output, { schemaVersion: 1, status: 'skip' })
    return { status: 'skip' }
  }
  const blob = readBoundBlob(repositoryRoot, eventSha, normalizedAlertPath)
  const file = await readFile(
    path.join(repositoryRoot, ...normalizedAlertPath.split('/')),
  )
  if (!file.equals(blob)) {
    throw new Error(
      `Checked-out source differs from its captured Git blob: ${alert.path}`,
    )
  }
  const context = makeSourceContext(blob, alert.startLine)
  const binding = {
    schemaVersion: 1 as const,
    baseCommit: eventSha,
    path: normalizedAlertPath,
    gitBlobSha: gitBlobSha(blob),
    fileSha256: sha256(blob),
    fileBytes: blob.byteLength,
    contextStartLine: context.startLine,
    contextEndLine: context.endLine,
    contextSha256: context.sha256,
  }
  const bundle: CodeqlBundle = {
    schemaVersion: 1,
    repository: { id: repositoryId, fullName: repository, defaultBranch },
    run: { id: runId, attempt: runAttempt },
    alert,
    sourceBinding: binding,
    modelInput: {
      alert: {
        message: alert.message,
        path: alert.path,
        ruleId: alert.ruleId,
        ...(alert.helpText ? { helpText: alert.helpText } : {}),
      },
      source: {
        content: context.content,
        sourceSha256: context.sha256,
        startLine: context.startLine,
      },
    },
  }
  if (sha256(bundle.modelInput.source.content) !== binding.contextSha256) {
    throw new Error('CodeQL context digest does not match its source binding.')
  }
  await writeJsonFile(opts.output, bundle)
  const outputPath = getEnvValue('GITHUB_OUTPUT')
  if (outputPath) {
    await appendFile(
      outputPath,
      `prepared=true\nalert-number=${alert.number}\nbranch=${branch}\n`,
    )
  }
  return { status: 'prepared', bundle }
}

function assertCapturedDefaultRun(config: {
  readonly repository: string
  readonly repositoryId: number
  readonly defaultBranch: string
  readonly eventRef: string
  readonly defaultRef: string
  readonly eventSha: string
  readonly runId: string
  readonly runAttempt: string
}): void {
  if (
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(config.repository) ||
    !Number.isSafeInteger(config.repositoryId) ||
    config.repositoryId < 1 ||
    config.defaultBranch.includes('..') ||
    config.defaultBranch.includes('\\') ||
    config.eventRef !== config.defaultRef ||
    !/^[a-f0-9]{40}$/u.test(config.eventSha) ||
    !/^\d+$/u.test(config.runId) ||
    !/^\d+$/u.test(config.runAttempt)
  ) {
    throw new Error(
      'CodeQL autofix only runs on the captured default-branch revision.',
    )
  }
}

export function assertBundleSource(
  repositoryRoot: string,
  bundle: CodeqlBundle,
): Buffer {
  assertCommit(repositoryRoot, bundle.sourceBinding.baseCommit)
  const content = readBoundBlob(
    repositoryRoot,
    bundle.sourceBinding.baseCommit,
    bundle.sourceBinding.path,
  )
  if (
    gitBlobSha(content) !== bundle.sourceBinding.gitBlobSha ||
    sha256(content) !== bundle.sourceBinding.fileSha256 ||
    content.byteLength !== bundle.sourceBinding.fileBytes
  ) {
    throw new Error(
      'CodeQL full source blob no longer matches its trusted binding.',
    )
  }
  const context = makeSourceContext(content, bundle.alert.startLine)
  if (
    context.startLine !== bundle.sourceBinding.contextStartLine ||
    context.endLine !== bundle.sourceBinding.contextEndLine ||
    context.sha256 !== bundle.sourceBinding.contextSha256 ||
    bundle.modelInput.source.sourceSha256 !== context.sha256
  ) {
    throw new Error('CodeQL excerpt, line offset or source digest changed.')
  }
  return content
}
