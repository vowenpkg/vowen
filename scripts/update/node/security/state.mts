/**
 * @file Explicit state machines, domain types, and SemVer helpers for Node.js
 *   security release tracking, workflow pin updates, and reminder/PR bots.
 */

export const NODE_PIN_STATES = Object.freeze({
  UP_TO_DATE: 'up-to-date',
  UPDATE_AVAILABLE: 'update-available',
  SCHEDULED_UPCOMING: 'scheduled-upcoming',
  RELEASE_DAY_POLLING: 'release-day-polling',
  EOL_UNPATCHED: 'eol-unpatched',
  FLOATING_MAJOR: 'floating-major',
} as const)

export type NodePinState =
  (typeof NODE_PIN_STATES)[keyof typeof NODE_PIN_STATES]

export const BOT_ACTIONS = Object.freeze({
  NOOP: 'noop',
  SET_REMINDER: 'set-reminder',
  POLL_RELEASE_DAY: 'poll-release-day',
  OPEN_PR: 'open-pr',
} as const)

export type BotAction = (typeof BOT_ACTIONS)[keyof typeof BOT_ACTIONS]

export const BOT_RUN_STATES = Object.freeze({
  INIT: 'init',
  CHECKED: 'checked',
  REMINDER_SYNCED: 'reminder-synced',
  POLLING_NOTED: 'polling-noted',
  PR_SYNCED: 'pr-synced',
  FALLBACK_ISSUE_NOTIFIED: 'fallback-issue-notified',
  NOOP: 'noop',
} as const)

export type BotRunState = (typeof BOT_RUN_STATES)[keyof typeof BOT_RUN_STATES]

export const BOT_RUN_TRANSITIONS: Readonly<
  Record<BotRunState, readonly BotRunState[]>
> = Object.freeze({
  [BOT_RUN_STATES.INIT]: [BOT_RUN_STATES.CHECKED],
  [BOT_RUN_STATES.CHECKED]: [
    BOT_RUN_STATES.NOOP,
    BOT_RUN_STATES.REMINDER_SYNCED,
    BOT_RUN_STATES.POLLING_NOTED,
    BOT_RUN_STATES.PR_SYNCED,
    BOT_RUN_STATES.FALLBACK_ISSUE_NOTIFIED,
  ],
  [BOT_RUN_STATES.REMINDER_SYNCED]: [],
  [BOT_RUN_STATES.POLLING_NOTED]: [],
  [BOT_RUN_STATES.PR_SYNCED]: [],
  [BOT_RUN_STATES.FALLBACK_ISSUE_NOTIFIED]: [],
  [BOT_RUN_STATES.NOOP]: [],
})

export function transitionBotRunState(
  current: BotRunState,
  next: BotRunState,
): BotRunState {
  const allowed = BOT_RUN_TRANSITIONS[current]
  if (!allowed.includes(next)) {
    throw new Error(`Invalid bot run state transition: ${current} -> ${next}`)
  }
  return next
}

export interface NodeSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: string
  readonly raw: string
}

export interface NodeReleaseEntry {
  readonly version: string
  readonly major: number
  readonly date: string
  readonly lts: string | false
  readonly security: boolean
  readonly prerelease: boolean
}

export interface MajorLineIndex {
  readonly major: number
  readonly latestStable: NodeReleaseEntry | undefined
  readonly latestSecurityStable: NodeReleaseEntry | undefined
  readonly latestPrerelease: NodeReleaseEntry | undefined
  readonly latestSecurityPrerelease: NodeReleaseEntry | undefined
  readonly allVersions: readonly NodeReleaseEntry[]
}

export interface NodeSecurityAdvisory {
  readonly slug: string
  readonly title: string
  readonly link: string
  readonly pubDate: string
  readonly status: 'upcoming' | 'available'
  readonly releaseDate: string | undefined
  readonly affectedMajors: readonly number[]
  readonly fixedVersions: readonly string[]
  readonly cves: readonly string[]
  readonly severity: string | undefined
}

export interface NodeScheduleEntry {
  readonly major: number
  readonly start: string | undefined
  readonly lts: string | undefined
  readonly maintenance: string | undefined
  readonly end: string | undefined
}

export interface NodeSecurityData {
  readonly index: ReadonlyMap<number, MajorLineIndex>
  readonly advisories: readonly NodeSecurityAdvisory[]
  readonly schedule: ReadonlyMap<number, NodeScheduleEntry>
}

export type PinKind =
  | 'node-version-file'
  | 'mise-tools-node'
  | 'workflow-scalar'
  | 'workflow-matrix-inline'
  | 'workflow-matrix-item'
  | 'workflow-env'
  | 'version-file-ref'

export interface WorkflowNodePin {
  readonly file: string
  readonly line: number
  readonly kind: PinKind
  readonly rawValue: string
  readonly version: string
  readonly major: number | undefined
  readonly hasVPrefix: boolean
  readonly isFloating: boolean
  readonly isPrerelease: boolean
  readonly startOffset: number
  readonly endOffset: number
  readonly targetFile: string | undefined
}

export interface PinEvaluation {
  readonly pin: WorkflowNodePin
  readonly state: NodePinState
  readonly targetVersion: string | undefined
  readonly eol: boolean
  readonly eolDate: string | undefined
  readonly advisories: readonly NodeSecurityAdvisory[]
  readonly reason: string
}

export interface UpcomingReminder {
  readonly advisory: NodeSecurityAdvisory
  readonly affectedRepoMajors: readonly number[]
  readonly releaseDate: string
  readonly daysUntil: number
  readonly inPollingWindow: boolean
  readonly recommendedCron: '17 */2 * * *'
}

export interface NodeSecurityReport {
  readonly today: string
  readonly discoveredFiles: readonly string[]
  readonly evaluations: readonly PinEvaluation[]
  readonly reminders: readonly UpcomingReminder[]
  readonly botAction: BotAction
  readonly updateCount: number
}

export interface BotRunResult {
  readonly state: BotRunState
  readonly action: BotAction
  readonly dryRun: boolean
  readonly branch: string | undefined
  readonly prNumber: number | undefined
  readonly prUrl: string | undefined
  readonly mergeable: boolean | null | undefined
  readonly mergeableState: string | undefined
  readonly skippedPush: boolean | undefined
  readonly issueNumber: number | undefined
  readonly issueUrl: string | undefined
  readonly changedFiles: readonly string[]
  readonly message: string
}

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u

export function parseNodeSemver(raw: string): NodeSemver | undefined {
  const match = SEMVER_RE.exec(raw.trim())
  if (!match) {
    return undefined
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? '',
    raw: raw.trim(),
  }
}

function comparePrereleaseIdentifiers(left: string, right: string): number {
  if (left === right) {
    return 0
  }
  if (!left) {
    return 1
  }
  if (!right) {
    return -1
  }
  const leftParts = left.split('.')
  const rightParts = right.split('.')
  const max = Math.max(leftParts.length, rightParts.length)
  for (let i = 0; i < max; i += 1) {
    const a = leftParts[i]
    const b = rightParts[i]
    if (a === undefined) {
      return -1
    }
    if (b === undefined) {
      return 1
    }
    if (a === b) {
      continue
    }
    const aNum = /^\d+$/u.test(a) ? Number(a) : undefined
    const bNum = /^\d+$/u.test(b) ? Number(b) : undefined
    if (aNum !== undefined && bNum !== undefined) {
      return aNum - bNum
    }
    if (aNum !== undefined) {
      return -1
    }
    if (bNum !== undefined) {
      return 1
    }
    return a < b ? -1 : 1
  }
  return 0
}

export function compareNodeSemver(leftRaw: string, rightRaw: string): number {
  const left = parseNodeSemver(leftRaw)
  const right = parseNodeSemver(rightRaw)
  if (!left || !right) {
    return leftRaw === rightRaw ? 0 : leftRaw < rightRaw ? -1 : 1
  }
  if (left.major !== right.major) {
    return left.major - right.major
  }
  if (left.minor !== right.minor) {
    return left.minor - right.minor
  }
  if (left.patch !== right.patch) {
    return left.patch - right.patch
  }
  return comparePrereleaseIdentifiers(left.prerelease, right.prerelease)
}

export function isNewerNodeVersion(
  candidate: string,
  current: string,
): boolean {
  return compareNodeSemver(candidate, current) > 0
}
