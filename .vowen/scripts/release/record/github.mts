import { isDeepStrictEqual } from 'node:util'
import { parseRemoteCiGitHubPushUrl } from '../../ci/gates/remote-target.mts'
import { rootPath, runCapture } from '../../registry/shared.mts'
import { isVerifiedReleaseLedgerGenesis } from './genesis-validation.mts'
import {
  createReleaseLedgerGenesis,
  pushReleaseLedgerGenesis,
  readInitializationReceipt,
  validRepositorySlug,
  writeInitializationReceipt,
} from './genesis.mts'
import { timestampCouldBeAtOrAfter } from './initialization-timestamp.mts'
import {
  hasPendingBoundFreshReleaseLedgerReceipt,
  resumeFreshReleaseLedgerInitialization,
} from './fresh-resume.mts'
import {
  releaseRecordList,
  releaseRecordRequest,
  resolveReleaseRecordRepository,
} from './github-request.mts'
import {
  assertReleaseRecordSuccessor,
  parseReleaseRecord,
  RELEASE_RECORD_BRANCH,
  releaseRecordPath,
  validateReleaseRecordHistory,
} from './model.mts'
import type { ReleaseLedgerInitializationReceipt } from './genesis.mts'
import type { ReleaseIdentity, ReleaseRecord } from './model.mts'

export {
  releaseRecordList,
  releaseRecordRequest,
  resolveReleaseRecordRepository,
}

export interface ReleaseRecordSnapshot {
  record: ReleaseRecord
  sha: string
}

export interface ReleaseRecordStore {
  read(
    identity: Pick<ReleaseIdentity, 'registry' | 'name' | 'version'>,
  ): Promise<ReleaseRecordSnapshot | undefined>
  write(
    record: ReleaseRecord,
    previous?: ReleaseRecordSnapshot | undefined,
  ): Promise<ReleaseRecordSnapshot>
}

function objectValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Release record API returned an invalid object.')
  }
  return value as Record<string, unknown>
}

function stringValue(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    throw new TypeError('Release record API returned an invalid string.')
  }
  return value
}

async function resolveReleaseRecordPushRepository(): Promise<{
  repository: string
  destination: string
}> {
  const result = await runCapture(
    'git',
    ['remote', 'get-url', '--push', '--all', 'origin'],
    rootPath,
  )
  const destinations = result.stdout
    .split(/\r?\n/u)
    .map(destination => destination.trim())
    .filter(Boolean)
  const repository = destinations[0]
    ? parseRemoteCiGitHubPushUrl(destinations[0])
    : undefined
  if (result.code !== 0 || destinations.length !== 1 || !repository) {
    throw new Error(
      'Cannot resolve a GitHub release ledger push destination from origin.',
    )
  }
  const destination = destinations[0]
  if (!destination) {
    throw new Error('GitHub release ledger push destination disappeared.')
  }
  return { repository, destination }
}

function requiredProtectionRulesPresent(rules: unknown): boolean {
  if (!Array.isArray(rules)) {
    return false
  }
  const required = ['deletion', 'non_fast_forward', 'required_linear_history']
  return required.every(type =>
    rules.some(item => objectValue(item)['type'] === type),
  )
}

function releaseRecordProtectionMatches(
  value: Record<string, unknown>,
  expectedRef: string,
  config: { requireVisibleBypassActors: boolean },
): boolean {
  const protectionOptions = {
    __proto__: null,
    ...config,
  }
  const { requireVisibleBypassActors } = protectionOptions
  if (value['enforcement'] !== 'active' || value['target'] !== 'branch') {
    return false
  }
  const conditions = objectValue(value['conditions'])
  const refs = objectValue(conditions['ref_name'])
  const included = refs['include']
  const excluded = refs['exclude']
  if (
    !Array.isArray(included) ||
    !included.includes(expectedRef) ||
    !Array.isArray(excluded) ||
    excluded.length !== 0
  ) {
    return false
  }
  const bypassActors = value['bypass_actors']
  return (
    (Object.hasOwn(value, 'bypass_actors')
      ? Array.isArray(bypassActors) && bypassActors.length === 0
      : !requireVisibleBypassActors) &&
    requiredProtectionRulesPresent(value['rules'])
  )
}

export const RELEASE_RECORD_MARKER = 'Vowen-Release-Record: '
async function verifyRemoteGenesis(
  repository: string,
  sha: string,
): Promise<void> {
  const commitResponse = await releaseRecordRequest(
    `repos/${repository}/git/commits/${sha}`,
  )
  if (
    commitResponse.status !== 200 ||
    !isVerifiedReleaseLedgerGenesis(commitResponse.data, sha, repository)
  ) {
    throw new Error(
      'Remote release ledger genesis is not a verified parentless commit.',
    )
  }
}

async function bindFreshSetupProtection(
  repository: string,
  rule: unknown,
  receipt: ReleaseLedgerInitializationReceipt,
): Promise<ReleaseLedgerInitializationReceipt> {
  if (!receipt.freshSetup) {
    throw new Error(
      'Release ledger receipt does not prove a fresh setup preflight.',
    )
  }
  const ruleValue = objectValue(rule)
  const rulesetId = stringValue(String(ruleValue['id']))
  const ruleset = objectValue(
    (await releaseRecordRequest(`repos/${repository}/rulesets/${rulesetId}`))
      .data,
  )
  const rulesetCreatedAt = stringValue(ruleset['created_at'])
  if (
    ruleValue['name'] !== RELEASE_RECORD_BRANCH ||
    ruleset['id'] !== ruleValue['id'] ||
    !timestampCouldBeAtOrAfter(rulesetCreatedAt, receipt.createdAt) ||
    !releaseRecordProtectionMatches(
      ruleset,
      `refs/heads/${RELEASE_RECORD_BRANCH}`,
      { requireVisibleBypassActors: true },
    ) ||
    (receipt.rulesetId !== undefined && receipt.rulesetId !== rulesetId) ||
    (receipt.rulesetCreatedAt !== undefined &&
      receipt.rulesetCreatedAt !== rulesetCreatedAt)
  ) {
    throw new Error(
      'Release ledger protection does not match the fresh setup receipt.',
    )
  }
  return { ...receipt, rulesetId, rulesetCreatedAt }
}

async function createReleaseLedgerRef(
  repository: string,
  candidateSha: string,
  destination: string,
): Promise<string> {
  try {
    await pushReleaseLedgerGenesis(repository, candidateSha, destination, {
      repositoryPath: rootPath,
    })
  } catch (error) {
    const raced = await releaseRecordRequest(
      `repos/${repository}/git/ref/heads/${RELEASE_RECORD_BRANCH}`,
    )
    if (raced.status === 404) {
      throw error
    }
    const winningSha = stringValue(
      objectValue(objectValue(raced.data)['object'])['sha'],
    )
    await verifyRemoteGenesis(repository, winningSha)
    return winningSha
  }
  const created = await releaseRecordRequest(
    `repos/${repository}/git/ref/heads/${RELEASE_RECORD_BRANCH}`,
  )
  const createdSha = stringValue(
    objectValue(objectValue(created.data)['object'])['sha'],
  )
  if (createdSha !== candidateSha) {
    throw new Error('Release ledger branch changed during genesis creation.')
  }
  await verifyRemoteGenesis(repository, createdSha)
  return createdSha
}

async function initializeMissingReleaseLedger(
  repository: string,
  prefix: string,
): Promise<void> {
  const receipt = readInitializationReceipt(repository, rootPath)
  if (hasPendingBoundFreshReleaseLedgerReceipt(receipt)) {
    if (await resumeFreshReleaseLedgerInitialization(repository)) {
      return
    }
  }
  const rules = await releaseRecordList(`${prefix}/rulesets`)
  const existingRule = rules.find(
    rule => objectValue(rule)['name'] === RELEASE_RECORD_BRANCH,
  )
  if (existingRule) {
    throw new Error(
      'Release ledger branch is missing while its protection exists. Publication is blocked to preserve any burned release history; restore the ledger branch from its durable history before retrying.',
    )
  }
  if (readInitializationReceipt(repository, rootPath)) {
    throw new Error(
      'A prior release ledger initialization receipt exists while the ref is missing. Restore the ledger branch from its durable history before retrying.',
    )
  }
  const originRepository = await resolveReleaseRecordRepository()
  const pushTarget = await resolveReleaseRecordPushRepository()
  if (
    originRepository.toLowerCase() !== repository.toLowerCase() ||
    pushTarget.repository.toLowerCase() !== repository.toLowerCase()
  ) {
    throw new Error(
      'Release ledger destination does not match the repository origin.',
    )
  }
  const genesisSha = await createReleaseLedgerGenesis(repository, {
    freshSetup: true,
    repositoryPath: rootPath,
  })
  await ensureReleaseRecordProtection(repository, { setup: true })
  let pendingReceipt = readInitializationReceipt(repository, rootPath)
  if (!pendingReceipt || pendingReceipt.state !== 'pending') {
    throw new Error('Release ledger initialization receipt is unavailable.')
  }
  const createdRules = await releaseRecordList(`${prefix}/rulesets`)
  const createdRule = createdRules.find(
    rule => objectValue(rule)['name'] === RELEASE_RECORD_BRANCH,
  )
  if (!createdRule) {
    throw new Error('Release ledger protection disappeared during setup.')
  }
  const boundReceipt = await bindFreshSetupProtection(
    repository,
    createdRule,
    pendingReceipt,
  )
  writeInitializationReceipt(boundReceipt, rootPath)
  pendingReceipt = boundReceipt
  const createdSha = await createReleaseLedgerRef(
    repository,
    genesisSha,
    pushTarget.destination,
  )
  await ensureReleaseRecordProtection(repository, { setup: false })
  writeInitializationReceipt(
    {
      ...pendingReceipt,
      state: 'completed',
      completedSha: createdSha,
    },
    rootPath,
  )
}

export function parseReleaseRecordCommit(value: unknown): ReleaseRecord {
  const message = stringValue(
    objectValue(objectValue(value)['commit'])['message'],
  )
  const lines = message
    .split(/\r?\n/u)
    .filter(line => line.startsWith(RELEASE_RECORD_MARKER))
  if (lines.length !== 1) {
    throw new Error(
      'Release ledger contains an unrecognized record modification.',
    )
  }
  return parseReleaseRecord(
    JSON.parse(lines[0]!.slice(RELEASE_RECORD_MARKER.length)),
  )
}

export async function ensureReleaseRecordProtection(
  repository: string,
  options: { retry?: boolean | undefined; setup?: boolean | undefined } = {},
): Promise<void> {
  const config = { __proto__: null, ...options }
  const { retry = true, setup = false } = config
  const endpoint = `repos/${repository}/rulesets`
  const listed = await releaseRecordList(endpoint)
  const rule = listed.find(
    value => objectValue(value)['name'] === RELEASE_RECORD_BRANCH,
  )
  const expectedRef = `refs/heads/${RELEASE_RECORD_BRANCH}`
  if (rule) {
    const detail = await releaseRecordRequest(
      `${endpoint}/${objectValue(rule)['id']}`,
    )
    if (
      !releaseRecordProtectionMatches(objectValue(detail.data), expectedRef, {
        requireVisibleBypassActors: setup,
      })
    ) {
      throw new Error(
        'Release ledger protection differs from the required append-only branch policy.',
      )
    }
    return
  }
  if (!setup || !retry) {
    throw new Error(
      'Release ledger protection is missing. Run pnpm run npm:release-record --setup with repository administration access.',
    )
  }
  try {
    await releaseRecordRequest(endpoint, {
      method: 'POST',
      body: {
        name: RELEASE_RECORD_BRANCH,
        target: 'branch',
        enforcement: 'active',
        bypass_actors: [],
        conditions: { ref_name: { include: [expectedRef], exclude: [] } },
        rules: [
          { type: 'deletion' },
          { type: 'non_fast_forward' },
          { type: 'required_linear_history' },
        ],
      },
    })
  } catch {
    await ensureReleaseRecordProtection(repository, { retry: false, setup })
    return
  }
  await ensureReleaseRecordProtection(repository, { retry: false, setup })
}

export async function createReleaseRecordStore(
  options: {
    repository?: string | undefined
    setup?: boolean | undefined
  } = {},
): Promise<ReleaseRecordStore> {
  const config = { __proto__: null, ...options }
  const { repository, setup = false } = config
  const repo = repository ?? (await resolveReleaseRecordRepository())
  if (!validRepositorySlug(repo)) {
    throw new Error('Release ledger destination must be an owner/name slug.')
  }
  const prefix = `repos/${repo}`
  const branch = await releaseRecordRequest(
    `${prefix}/git/ref/heads/${RELEASE_RECORD_BRANCH}`,
  )
  if (branch.status === 404) {
    if (!setup) {
      throw new Error(
        'Release ledger branch is missing. Run pnpm run npm:release-record --setup with repository administration access.',
      )
    }
    await initializeMissingReleaseLedger(repo, prefix)
  } else {
    const receipt = readInitializationReceipt(repo, rootPath)
    const freshResumeEligible =
      setup && hasPendingBoundFreshReleaseLedgerReceipt(receipt)
    if (freshResumeEligible) {
      if (!(await resumeFreshReleaseLedgerInitialization(repo))) {
        throw new Error('Fresh release ledger initialization could not resume.')
      }
    } else {
      await ensureReleaseRecordProtection(repo, { setup })
      if (setup && receipt?.state === 'pending') {
        if (receipt.freshSetup) {
          throw new Error(
            'Fresh release ledger receipt is not bound to its protection snapshot.',
          )
        }
        const currentSha = stringValue(
          objectValue(objectValue(branch.data)['object'])['sha'],
        )
        if (currentSha !== receipt.sha) {
          throw new Error(
            'Release ledger initialization receipt does not match the existing branch.',
          )
        }
        await verifyRemoteGenesis(repo, currentSha)
        writeInitializationReceipt(
          { ...receipt, state: 'completed', completedSha: currentSha },
          rootPath,
        )
      }
    }
  }
  const store: ReleaseRecordStore = {
    async read(identity) {
      const filename = releaseRecordPath(identity)
      const head = await releaseRecordRequest(
        `${prefix}/git/ref/heads/${RELEASE_RECORD_BRANCH}`,
      )
      const revision = stringValue(
        objectValue(objectValue(head.data)['object'])['sha'],
      )
      const history = await releaseRecordList(
        `${prefix}/commits?sha=${revision}&path=${filename}`,
      )
      const records = history.toReversed().map(parseReleaseRecordCommit)
      const latest = validateReleaseRecordHistory(records)
      for (let i = 0, { length } = records; i < length; i += 1) {
        const record = records[i]!
        if (releaseRecordPath(record) !== filename) {
          throw new Error(
            'Release history contains a different package identity.',
          )
        }
      }
      const response = await releaseRecordRequest(
        `${prefix}/contents/${filename}?ref=${revision}`,
      )
      if (response.status === 404) {
        if (latest) {
          throw new Error(
            'Release record is missing but its history exists. Publication is blocked.',
          )
        }
        return undefined
      }
      const value = objectValue(response.data)
      if (value['encoding'] !== 'base64') {
        throw new TypeError('Release record content encoding is invalid.')
      }
      const record = parseReleaseRecord(
        JSON.parse(
          Buffer.from(stringValue(value['content']), 'base64').toString('utf8'),
        ),
      )
      if (!latest || !isDeepStrictEqual(record, latest)) {
        throw new Error(
          'Release record differs from its durable history. Publication is blocked.',
        )
      }
      return { __proto__: null, record, sha: stringValue(value['sha']) }
    },
    async write(record, previous) {
      const current = await store.read(record)
      const expectedRecord = previous
        ? JSON.parse(JSON.stringify(previous.record))
        : undefined
      if (
        current?.sha !== previous?.sha ||
        !isDeepStrictEqual(current?.record, expectedRecord)
      ) {
        throw new Error(
          'Release record changed before its conditional write. Read the record and retry.',
        )
      }
      if (previous) {
        assertReleaseRecordSuccessor(previous.record, record)
      } else {
        validateReleaseRecordHistory([record])
      }
      const response = await releaseRecordRequest(
        `${prefix}/contents/${releaseRecordPath(record)}`,
        {
          method: 'PUT',
          body: {
            branch: RELEASE_RECORD_BRANCH,
            message: `chore(release): record ${record.state} for ${record.name}@${record.version}\n\n${RELEASE_RECORD_MARKER}${JSON.stringify(record)}`,
            content: Buffer.from(`${JSON.stringify(record)}\n`).toString(
              'base64',
            ),
            ...(previous ? { sha: previous.sha } : {}),
          },
        },
      )
      const written = {
        record,
        sha: stringValue(
          objectValue(objectValue(response.data)['content'])['sha'],
        ),
      }
      await store.read(record)
      return written
    },
  }
  return store
}
