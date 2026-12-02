/**
 * @file Evaluate scanned Node.js pins against release metadata, security
 *   advisories, and EOL schedules, and apply byte-preserving updates.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { discoverNodePinFiles, scanNodePinsInText } from './scan.mts'
import { BOT_ACTIONS, NODE_PIN_STATES, isNewerNodeVersion } from './state.mts'

import type {
  BotAction,
  NodeReleaseEntry,
  NodeSecurityAdvisory,
  NodeSecurityData,
  NodeSecurityReport,
  PinEvaluation,
  UpcomingReminder,
  WorkflowNodePin,
} from './state.mts'

export { discoverNodePinFiles, scanNodePinsInText }

function diffDaysUtc(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`)
  const toMs = Date.parse(`${toIso}T00:00:00Z`)
  return Math.round((toMs - fromMs) / 86_400_000)
}

function findSecurityCandidate(
  pin: WorkflowNodePin,
  data: NodeSecurityData,
): NodeReleaseEntry | undefined {
  if (pin.major === undefined) {
    return undefined
  }
  const line = data.index.get(pin.major)
  return pin.isPrerelease
    ? line?.latestSecurityPrerelease
    : line?.latestSecurityStable
}

function findPollingAdvisory(
  upcoming: readonly NodeSecurityAdvisory[],
  todayIso: string,
): NodeSecurityAdvisory | undefined {
  return upcoming.find(a => {
    if (!a.releaseDate) {
      return false
    }
    const delta = diffDaysUtc(a.releaseDate, todayIso)
    return delta >= 0 && delta <= 1
  })
}

function evaluateSinglePin(
  pin: WorkflowNodePin,
  data: NodeSecurityData,
  todayIso: string,
): PinEvaluation {
  if (pin.kind === 'version-file-ref' || pin.major === undefined) {
    return {
      pin,
      state: NODE_PIN_STATES.UP_TO_DATE,
      targetVersion: undefined,
      eol: false,
      eolDate: undefined,
      advisories: [],
      reason: `Delegates to ${pin.targetFile ?? pin.rawValue}.`,
    }
  }

  const eolDate = data.schedule.get(pin.major)?.end
  const eol = eolDate !== undefined && eolDate <= todayIso
  const matchingAdvisories = data.advisories.filter(a =>
    a.affectedMajors.includes(pin.major!),
  )
  const upcoming = matchingAdvisories.filter(a => a.status === 'upcoming')

  if (pin.isFloating) {
    return {
      pin,
      state: NODE_PIN_STATES.FLOATING_MAJOR,
      targetVersion: undefined,
      eol,
      eolDate,
      advisories: matchingAdvisories,
      reason: eol
        ? `Floating pin "${pin.rawValue}" targets EOL major ${pin.major}.x (ended ${eolDate}).`
        : `Floating pin "${pin.rawValue}" tracks major ${pin.major}.x automatically.`,
    }
  }

  const securityCandidate = findSecurityCandidate(pin, data)
  if (
    securityCandidate &&
    isNewerNodeVersion(securityCandidate.version, pin.version)
  ) {
    return {
      pin,
      state: NODE_PIN_STATES.UPDATE_AVAILABLE,
      targetVersion: securityCandidate.version,
      eol,
      eolDate,
      advisories: matchingAdvisories,
      reason: `Security release ${securityCandidate.version} is available for Node ${pin.major}.x (currently ${pin.version}).`,
    }
  }

  const polling = findPollingAdvisory(upcoming, todayIso)
  if (polling) {
    return {
      pin,
      state: NODE_PIN_STATES.RELEASE_DAY_POLLING,
      targetVersion: undefined,
      eol,
      eolDate,
      advisories: matchingAdvisories,
      reason: `Scheduled security release (${polling.releaseDate}) for Node ${pin.major}.x is in its release-day polling window.`,
    }
  }

  if (upcoming.length > 0) {
    return {
      pin,
      state: NODE_PIN_STATES.SCHEDULED_UPCOMING,
      targetVersion: undefined,
      eol,
      eolDate,
      advisories: matchingAdvisories,
      reason: `Upcoming security release scheduled for ${upcoming[0]!.releaseDate ?? 'soon'} affecting Node ${pin.major}.x.`,
    }
  }

  if (eol) {
    return {
      pin,
      state: NODE_PIN_STATES.EOL_UNPATCHED,
      targetVersion: undefined,
      eol: true,
      eolDate,
      advisories: matchingAdvisories,
      reason: `Node ${pin.major}.x reached EOL on ${eolDate} with no newer security patch available.`,
    }
  }

  return {
    pin,
    state: NODE_PIN_STATES.UP_TO_DATE,
    targetVersion: undefined,
    eol: false,
    eolDate,
    advisories: matchingAdvisories,
    reason: `Pin ${pin.version} is up to date with known Node ${pin.major}.x security releases.`,
  }
}

export function evaluateNodeSecurity(
  rootDir: string,
  data: NodeSecurityData,
  todayIso = new Date().toISOString().slice(0, 10),
): NodeSecurityReport {
  const discoveredFiles = discoverNodePinFiles(rootDir)
  const evaluations: PinEvaluation[] = []
  const repoMajors = new Set<number>()

  for (const relFile of discoveredFiles) {
    const text = readFileSync(path.join(rootDir, relFile), 'utf8')
    for (const pin of scanNodePinsInText(relFile, text)) {
      if (pin.major !== undefined) {
        repoMajors.add(pin.major)
      }
      evaluations.push(evaluateSinglePin(pin, data, todayIso))
    }
  }

  const reminders: UpcomingReminder[] = []
  for (const advisory of data.advisories) {
    if (advisory.status !== 'upcoming' || !advisory.releaseDate) {
      continue
    }
    const affectedRepoMajors = advisory.affectedMajors.filter(m =>
      repoMajors.has(m),
    )
    if (affectedRepoMajors.length === 0) {
      continue
    }
    const daysUntil = diffDaysUtc(todayIso, advisory.releaseDate)
    reminders.push({
      advisory,
      affectedRepoMajors,
      releaseDate: advisory.releaseDate,
      daysUntil,
      inPollingWindow: daysUntil <= 0 && daysUntil >= -1,
      recommendedCron: '17 */2 * * *',
    })
  }

  const sortedEvaluations = evaluations.toSorted((a, b) => {
    const fileCmp = a.pin.file.localeCompare(b.pin.file)
    if (fileCmp !== 0) {
      return fileCmp
    }
    return a.pin.line !== b.pin.line
      ? a.pin.line - b.pin.line
      : a.pin.startOffset - b.pin.startOffset
  })
  const sortedReminders = reminders.toSorted((a, b) => {
    const dateCmp = a.releaseDate.localeCompare(b.releaseDate)
    return dateCmp !== 0
      ? dateCmp
      : a.advisory.slug.localeCompare(b.advisory.slug)
  })

  const updateCount = sortedEvaluations.filter(
    e => e.state === NODE_PIN_STATES.UPDATE_AVAILABLE,
  ).length

  let botAction: BotAction = BOT_ACTIONS.NOOP
  if (updateCount > 0) {
    botAction = BOT_ACTIONS.OPEN_PR
  } else if (sortedReminders.some(r => r.inPollingWindow)) {
    botAction = BOT_ACTIONS.POLL_RELEASE_DAY
  } else if (sortedReminders.length > 0) {
    botAction = BOT_ACTIONS.SET_REMINDER
  }

  return {
    today: todayIso,
    discoveredFiles,
    evaluations: sortedEvaluations,
    reminders: sortedReminders,
    botAction,
    updateCount,
  }
}

export function applyWorkflowPinUpdates(
  rootDir: string,
  evaluations: readonly PinEvaluation[],
  options: { readonly dryRun?: boolean | undefined } = {},
): string[] {
  const byFile = new Map<string, PinEvaluation[]>()
  for (const ev of evaluations) {
    if (ev.state !== NODE_PIN_STATES.UPDATE_AVAILABLE || !ev.targetVersion) {
      continue
    }
    const list = byFile.get(ev.pin.file) ?? []
    list.push(ev)
    byFile.set(ev.pin.file, list)
  }

  const changedFiles: string[] = []
  for (const [relFile, list] of byFile) {
    const absPath = path.join(rootDir, relFile)
    const original = readFileSync(absPath, 'utf8')
    let updated = original
    const sorted = list.toSorted(
      (a, b) => b.pin.startOffset - a.pin.startOffset,
    )
    for (const ev of sorted) {
      const replacement = ev.pin.hasVPrefix
        ? `v${ev.targetVersion}`
        : ev.targetVersion!
      updated =
        updated.slice(0, ev.pin.startOffset) +
        replacement +
        updated.slice(ev.pin.endOffset)
    }
    if (updated !== original) {
      changedFiles.push(relFile)
      if (!options.dryRun) {
        writeFileSync(absPath, updated, 'utf8')
      }
    }
  }
  return changedFiles.toSorted()
}
