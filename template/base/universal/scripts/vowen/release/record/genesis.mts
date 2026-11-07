import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { rootPath, runCapture } from '../../registry/shared.mts'
import { RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX } from './genesis-contract.mts'
import { parseUtcTimestampInterval } from './initialization-timestamp.mts'
import { RELEASE_RECORD_BRANCH } from './model.mts'
import type { LedgerRecoveryEvidence } from './recovery-evidence.mts'
import { parseLedgerRecoveryReceipt } from './recovery-receipt.mts'

export { RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX } from './genesis-contract.mts'

function objectValue(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new TypeError('Release record API returned an invalid object.')
  }
  return value
}

function stringValue(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new TypeError('Release record API returned an invalid string.')
  }
  return value
}

const INITIALIZATION_RECEIPT_DIRECTORY = 'keel-release-record-initialization'
export interface ReleaseLedgerInitializationReceipt {
  completedSha?: string | undefined
  createdAt: string
  freshSetup: boolean
  repository: string
  ref: string
  sha: string
  rulesetCreatedAt?: string | undefined
  rulesetId?: string | undefined
  state: 'pending' | 'completed'
  recovery?:
    | { recordedAt: string; evidence: LedgerRecoveryEvidence }
    | undefined
}

export function validRepositorySlug(repository: string): boolean {
  // Captures the owner and repository path segments separately.
  const match = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/u.exec(repository)
  return (
    match !== null &&
    match[1] !== '.' &&
    match[1] !== '..' &&
    match[2] !== '.' &&
    match[2] !== '..'
  )
}

function initializationReceiptPath(
  repository: string,
  repositoryPath: string,
): string {
  const basename = repository.toLowerCase().replaceAll('/', '--')
  const gitEntry = path.join(repositoryPath, '.git')
  let gitDirectory: string
  if (lstatSync(gitEntry).isDirectory()) {
    gitDirectory = gitEntry
  } else {
    const pointer = readFileSync(gitEntry, 'utf8').trim()
    const match = /^gitdir: (.+)$/u.exec(pointer)
    if (!match?.[1]) {
      throw new Error('Cannot locate the local Git metadata directory.')
    }
    gitDirectory = path.resolve(repositoryPath, match[1])
  }
  try {
    const commonDirectory = readFileSync(
      path.join(gitDirectory, 'commondir'),
      'utf8',
    ).trim()
    gitDirectory = path.resolve(gitDirectory, commonDirectory)
  } catch (error) {
    if (
      typeof error !== 'object' ||
      error === null ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    ) {
      throw error
    }
  }
  return path.join(
    gitDirectory,
    INITIALIZATION_RECEIPT_DIRECTORY,
    `${basename}.json`,
  )
}

export function readInitializationReceipt(
  repository: string,
  repositoryPath: string,
): ReleaseLedgerInitializationReceipt | undefined {
  const filename = initializationReceiptPath(repository, repositoryPath)
  let content: string
  try {
    content = readFileSync(filename, 'utf8')
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return undefined
    }
    throw error
  }
  return parseInitializationReceipt(JSON.parse(content), repository)
}

function parseInitializationReceipt(
  input: unknown,
  repository: string,
): ReleaseLedgerInitializationReceipt {
  const value = objectValue(input)
  const ref = stringValue(value['ref'])
  const sha = stringValue(value['sha'])
  const state = value['state']
  const createdAt = stringValue(value['createdAt'])
  const freshSetup = value['freshSetup']
  if (
    value['repository'] !== repository.toLowerCase() ||
    ref !== `refs/heads/${RELEASE_RECORD_BRANCH}` ||
    (state !== 'completed' && state !== 'pending') ||
    typeof freshSetup !== 'boolean' ||
    parseUtcTimestampInterval(createdAt) === undefined ||
    // Accepts SHA-1 and SHA-256 Git object IDs.
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(sha)
  ) {
    throw new Error(
      'Release ledger initialization receipt does not match this destination.',
    )
  }
  const receipt: ReleaseLedgerInitializationReceipt = {
    repository: repository.toLowerCase(),
    ref,
    sha,
    state,
    createdAt,
    freshSetup,
  }
  extendInitializationReceipt(receipt, value, repository)
  return receipt
}

function extendInitializationReceipt(
  receipt: ReleaseLedgerInitializationReceipt,
  value: Record<string, unknown>,
  repository: string,
): void {
  const hasRulesetId = Object.hasOwn(value, 'rulesetId')
  const hasRulesetCreatedAt = Object.hasOwn(value, 'rulesetCreatedAt')
  if (hasRulesetId !== hasRulesetCreatedAt) {
    throw new Error('Release ledger initialization receipt is incomplete.')
  }
  if (hasRulesetId) {
    const rulesetId = value['rulesetId']
    const rulesetCreatedAt = value['rulesetCreatedAt']
    if (
      typeof rulesetId !== 'string' ||
      !rulesetId ||
      typeof rulesetCreatedAt !== 'string' ||
      parseUtcTimestampInterval(rulesetCreatedAt) === undefined
    ) {
      throw new Error('Release ledger initialization receipt is invalid.')
    }
    receipt.rulesetId = rulesetId
    receipt.rulesetCreatedAt = rulesetCreatedAt
  }
  if (typeof value['completedSha'] === 'string') {
    receipt.completedSha = value['completedSha']
  }
  if (value['recovery'] !== undefined) {
    receipt.recovery = parseLedgerRecoveryReceipt(value['recovery'], repository)
  }
}

export function writeInitializationReceipt(
  receipt: ReleaseLedgerInitializationReceipt,
  repositoryPath: string,
): void {
  const filename = initializationReceiptPath(receipt.repository, repositoryPath)
  mkdirSync(path.dirname(filename), { recursive: true })
  const temporary = `${filename}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(receipt)}\n`, {
    mode: 0o600,
    flag: 'wx',
  })
  const receiptFile = openSync(temporary, 'r')
  fsyncSync(receiptFile)
  closeSync(receiptFile)
  renameSync(temporary, filename)
}

async function requiredGitOutput(
  args: string[],
  repositoryPath: string,
): Promise<string> {
  const result = await runCapture(
    'git',
    ['--no-replace-objects', ...args],
    repositoryPath,
  )
  if (result.code !== 0) {
    throw new Error(
      `Release ledger initialization Git command failed: git ${args[0]}.`,
    )
  }
  return result.stdout.trim()
}

export async function verifyLocalGenesis(
  repository: string,
  sha: string,
  repositoryPath: string,
): Promise<void> {
  const rawCommit = await requiredGitOutput(
    ['cat-file', '-p', sha],
    repositoryPath,
  )
  const separatorIndex = rawCommit.indexOf('\n\n')
  const headers = separatorIndex < 0 ? '' : rawCommit.slice(0, separatorIndex)
  const rawMessage =
    separatorIndex < 0 ? '' : rawCommit.slice(separatorIndex + 2)
  const message = rawMessage?.replace(/\n$/u, '')
  if (
    !headers ||
    message !==
      `${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${repository.toLowerCase()}`
  ) {
    throw new Error('Release ledger genesis commit message is invalid.')
  }
  const headerLines = headers.split(/\r?\n/u)
  const tree = headerLines.find(line => line.startsWith('tree '))?.slice(5)
  if (
    !tree ||
    headerLines.filter(line => line.startsWith('parent ')).length !== 0 ||
    (await requiredGitOutput(['cat-file', '-p', tree], repositoryPath)) !== ''
  ) {
    throw new Error(
      'Release ledger genesis must have an empty tree and no parents.',
    )
  }
  await requiredGitOutput(['verify-commit', sha], repositoryPath)
}

export async function createReleaseLedgerGenesis(
  repository: string,
  options: {
    freshSetup?: boolean | undefined
    repositoryPath?: string | undefined
  } = {},
): Promise<string> {
  const { freshSetup = false, repositoryPath = rootPath } = options
  if (!validRepositorySlug(repository)) {
    throw new Error('Release ledger destination must be an owner/name slug.')
  }
  const receipt = readInitializationReceipt(repository, repositoryPath)
  if (receipt) {
    if (freshSetup && !receipt.freshSetup) {
      throw new Error(
        'Release ledger receipt is not bound to a fresh setup preflight.',
      )
    }
    await verifyLocalGenesis(repository, receipt.sha, repositoryPath)
    return receipt.sha
  }
  const tree = await requiredGitOutput(
    ['hash-object', '-w', '-t', 'tree', os.devNull],
    repositoryPath,
  )
  const sha = await requiredGitOutput(
    [
      'commit-tree',
      tree,
      '-S',
      '-m',
      `${RELEASE_LEDGER_GENESIS_MESSAGE_PREFIX}${repository.toLowerCase()}`,
    ],
    repositoryPath,
  )
  await verifyLocalGenesis(repository, sha, repositoryPath)
  writeInitializationReceipt(
    {
      repository: repository.toLowerCase(),
      ref: `refs/heads/${RELEASE_RECORD_BRANCH}`,
      sha,
      state: 'pending',
      createdAt: new Date().toISOString(),
      freshSetup,
    },
    repositoryPath,
  )
  return sha
}

export async function pushReleaseLedgerGenesis(
  repository: string,
  candidateSha: string,
  destination: string,
  options: { repositoryPath?: string | undefined } = {},
): Promise<void> {
  const repositoryPath = options.repositoryPath ?? rootPath
  if (!validRepositorySlug(repository)) {
    throw new Error('Release ledger destination must be an owner/name slug.')
  }
  await verifyLocalGenesis(repository, candidateSha, repositoryPath)
  const ref = `refs/heads/${RELEASE_RECORD_BRANCH}`
  const push = await runCapture(
    'git',
    [
      'push',
      '--porcelain',
      '--no-follow-tags',
      `--force-with-lease=${ref}:`,
      destination,
      `${candidateSha}:${ref}`,
    ],
    repositoryPath,
  )
  if (push.code !== 0) {
    throw new Error('Release ledger branch creation was rejected.')
  }
}
