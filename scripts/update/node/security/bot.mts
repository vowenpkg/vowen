#!/usr/bin/env node
/**
 * @file Automated Node.js security release bot: sets reminder issues for
 *   upcoming releases, posts once-per-day release-day polling updates, and
 *   opens/updates a mergeable, deduplicated PR when security patches land
 *   (with graceful issue fallback if the token lacks `workflows` permission).
 */

import path from 'node:path'
import process from 'node:process'

import {
  REPO_ROOT,
  isMainModule,
  runMain,
} from '../../../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../../../packages/check/codify/runtime.mts'
import { readFlagValue } from '../../../../packages/check/codify/shared.mts'

import { fetchNodeSecurityData } from './advisories.mts'
import {
  createDefaultGitHub,
  defaultGit,
  findOpenIssueByMarker,
  gitWithAuthArgs,
  isWorkflowPermissionError,
  postIssueCommentIfMissing,
  resolveDefaultBaseBranch,
  syncFallbackIssue,
  syncPullRequest,
  upsertReminderIssue,
} from './github.mts'
import {
  POLLING_MARKER_PREFIX,
  PR_LINKED_MARKER_PREFIX,
  REMINDER_MARKER_PREFIX,
} from './render.mts'
import { BOT_ACTIONS, BOT_RUN_STATES, transitionBotRunState } from './state.mts'
import { applyWorkflowPinUpdates, evaluateNodeSecurity } from './workflows.mts'

import type { FetchText } from './advisories.mts'
import type { GitHubRequest, GitRunner } from './github.mts'
import type { BotRunResult, NodeSecurityReport } from './state.mts'

export const DEFAULT_BOT_BRANCH = 'chore/node-security-release'
const BOT_GIT_NAME = 'vowen-bot[bot]'
const BOT_GIT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com'

export const scriptMeta: ScriptMeta = {
  describe:
    'Run the Node.js security release reminder, release-day polling, and PR bot',
  help: 'Usage: node scripts/update/node/security/bot.mts [--root <dir>] [--repo <owner/repo>] [--base <branch>] [--today <YYYY-MM-DD>] [--dry-run] [--json]',
  json: 'native',
  intents: [
    'run node security release bot',
    'set node security reminder',
    'open node security pr',
  ],
}

export interface BotDependencies {
  readonly fetchText?: FetchText | undefined
  readonly git?: GitRunner | undefined
  readonly github?: GitHubRequest | undefined
  readonly token?: string | undefined
}

function emptyResult(
  partial: Omit<
    BotRunResult,
    | 'branch'
    | 'prNumber'
    | 'prUrl'
    | 'mergeable'
    | 'mergeableState'
    | 'skippedPush'
    | 'issueNumber'
    | 'issueUrl'
  > &
    Partial<BotRunResult>,
): BotRunResult {
  return {
    branch: undefined,
    prNumber: undefined,
    prUrl: undefined,
    mergeable: undefined,
    mergeableState: undefined,
    skippedPush: undefined,
    issueNumber: undefined,
    issueUrl: undefined,
    ...partial,
  }
}

async function runBotReminderOrPolling(
  github: GitHubRequest,
  repo: string,
  report: NodeSecurityReport,
  todayIso: string,
): Promise<BotRunResult> {
  const primaryReminder =
    report.reminders.find(r => r.inPollingWindow) ?? report.reminders[0]!
  const issue = await upsertReminderIssue(github, repo, primaryReminder, report)
  const nextState =
    report.botAction === BOT_ACTIONS.POLL_RELEASE_DAY
      ? BOT_RUN_STATES.POLLING_NOTED
      : BOT_RUN_STATES.REMINDER_SYNCED
  if (report.botAction === BOT_ACTIONS.POLL_RELEASE_DAY) {
    await postIssueCommentIfMissing(
      github,
      repo,
      issue.number,
      `${POLLING_MARKER_PREFIX}${primaryReminder.advisory.slug}:${todayIso} -->`,
      `Polling active on ${todayIso}: checking \`nodejs.org\` every 2 hours for ${primaryReminder.affectedRepoMajors.map(m => `${m}.x`).join(', ')} security patches.`,
    )
  }
  return emptyResult({
    state: nextState,
    action: report.botAction,
    dryRun: false,
    issueNumber: issue.number,
    issueUrl: issue.html_url,
    changedFiles: [],
    message: `Synced reminder issue #${issue.number} (${nextState}).`,
  })
}

async function runBotOpenPr(config: {
  readonly rootDir: string
  readonly repo: string
  readonly explicitBase: string | undefined
  readonly token: string
  readonly github: GitHubRequest
  readonly git: GitRunner
  readonly report: NodeSecurityReport
}): Promise<BotRunResult> {
  const { rootDir, repo, explicitBase, token, github, git, report } = config
  const baseBranch = await resolveDefaultBaseBranch(github, repo, explicitBase)
  const fetchedBase = git(
    gitWithAuthArgs(token, ['fetch', '--depth=1', 'origin', baseBranch]),
    rootDir,
  )
  git(
    fetchedBase.status === 0
      ? ['checkout', '-B', DEFAULT_BOT_BRANCH, `origin/${baseBranch}`]
      : ['checkout', '-B', DEFAULT_BOT_BRANCH],
    rootDir,
  )

  const changedFiles = applyWorkflowPinUpdates(rootDir, report.evaluations, {
    dryRun: false,
  })
  if (changedFiles.length === 0) {
    return emptyResult({
      state: BOT_RUN_STATES.NOOP,
      action: BOT_ACTIONS.NOOP,
      dryRun: false,
      changedFiles: [],
      message: 'No Node.js security updates needed after rebasing onto base.',
    })
  }

  git(['add', ...changedFiles], rootDir)
  if (git(['diff', '--cached', '--quiet'], rootDir).status === 0) {
    return emptyResult({
      state: BOT_RUN_STATES.NOOP,
      action: BOT_ACTIONS.NOOP,
      dryRun: false,
      changedFiles: [],
      message: 'Working tree already matches target Node.js security pins.',
    })
  }

  git(
    [
      '-c',
      `user.name=${BOT_GIT_NAME}`,
      '-c',
      `user.email=${BOT_GIT_EMAIL}`,
      'commit',
      '-m',
      'chore(ci): update Node.js pins for security release',
    ],
    rootDir,
  )

  const fetchedBranch = git(
    gitWithAuthArgs(token, [
      'fetch',
      '--depth=1',
      'origin',
      DEFAULT_BOT_BRANCH,
    ]),
    rootDir,
  )
  const sameAsRemote =
    fetchedBranch.status === 0 &&
    git(['diff', '--quiet', 'FETCH_HEAD', 'HEAD'], rootDir).status === 0

  if (!sameAsRemote) {
    const push = git(
      gitWithAuthArgs(token, [
        'push',
        '--force-with-lease',
        'origin',
        DEFAULT_BOT_BRANCH,
      ]),
      rootDir,
    )
    if (push.status !== 0 && isWorkflowPermissionError(push.stderr)) {
      const issue = await syncFallbackIssue(github, repo, changedFiles)
      return emptyResult({
        state: BOT_RUN_STATES.FALLBACK_ISSUE_NOTIFIED,
        action: report.botAction,
        dryRun: false,
        branch: DEFAULT_BOT_BRANCH,
        issueNumber: issue.number,
        issueUrl: issue.html_url,
        changedFiles,
        message: `Push blocked by workflows permission; notified issue #${issue.number}.`,
      })
    }
    if (push.status !== 0) {
      throw new Error(`git push failed (exit ${push.status})`)
    }
  }

  const openReminder = report.reminders[0]
    ? await findOpenIssueByMarker(
        github,
        repo,
        `${REMINDER_MARKER_PREFIX}${report.reminders[0].advisory.slug} -->`,
      )
    : undefined
  const pr = await syncPullRequest(
    github,
    repo,
    DEFAULT_BOT_BRANCH,
    baseBranch,
    report,
    changedFiles,
    openReminder?.number,
  )

  if (openReminder) {
    await postIssueCommentIfMissing(
      github,
      repo,
      openReminder.number,
      `${PR_LINKED_MARKER_PREFIX}${pr.number} -->`,
      `Opened/updated Node.js security release PR #${pr.number}: ${pr.html_url}`,
    )
  }

  return emptyResult({
    state: BOT_RUN_STATES.PR_SYNCED,
    action: report.botAction,
    dryRun: false,
    branch: DEFAULT_BOT_BRANCH,
    prNumber: pr.number,
    prUrl: pr.html_url,
    mergeable: pr.mergeable,
    mergeableState: pr.mergeable_state,
    skippedPush: sameAsRemote,
    issueNumber: openReminder?.number,
    issueUrl: openReminder?.html_url,
    changedFiles,
    message: `Synced PR #${pr.number} (${pr.html_url}).`,
  })
}

function dryRunResult(
  rootDir: string,
  report: NodeSecurityReport,
): BotRunResult {
  const changedFiles =
    report.botAction === BOT_ACTIONS.OPEN_PR
      ? applyWorkflowPinUpdates(rootDir, report.evaluations, { dryRun: true })
      : []
  const nextState =
    report.botAction === BOT_ACTIONS.OPEN_PR
      ? BOT_RUN_STATES.PR_SYNCED
      : report.botAction === BOT_ACTIONS.POLL_RELEASE_DAY
        ? BOT_RUN_STATES.POLLING_NOTED
        : BOT_RUN_STATES.REMINDER_SYNCED
  return emptyResult({
    state: nextState,
    action: report.botAction,
    dryRun: true,
    branch:
      report.botAction === BOT_ACTIONS.OPEN_PR ? DEFAULT_BOT_BRANCH : undefined,
    changedFiles,
    message: `DRY RUN (${report.botAction}): updates=${report.updateCount}, reminders=${report.reminders.length}`,
  })
}

function parseBotArgs(argv: readonly string[], deps: BotDependencies) {
  return {
    rootDir: path.resolve(readFlagValue(argv, '--root') ?? REPO_ROOT),
    repo:
      readFlagValue(argv, '--repo') ?? process.env['GITHUB_REPOSITORY'] ?? '',
    explicitBase: readFlagValue(argv, '--base'),
    todayIso:
      readFlagValue(argv, '--today') ?? new Date().toISOString().slice(0, 10),
    dryRun: argv.includes('--dry-run'),
    json: argv.includes('--json'),
    token:
      deps.token ??
      process.env['GH_TOKEN'] ??
      process.env['GITHUB_TOKEN'] ??
      '',
  }
}

export async function runBot(
  argv = process.argv.slice(2),
  deps: BotDependencies = {},
): Promise<{ readonly exitCode: number; readonly result: BotRunResult }> {
  const { rootDir, repo, explicitBase, todayIso, dryRun, json, token } =
    parseBotArgs(argv, deps)

  const state = transitionBotRunState(
    BOT_RUN_STATES.INIT,
    BOT_RUN_STATES.CHECKED,
  )
  const data = await fetchNodeSecurityData({
    fetchText: deps.fetchText,
    todayIso,
  })
  const report = evaluateNodeSecurity(rootDir, data, todayIso)

  const emit = (
    result: BotRunResult,
  ): { exitCode: number; result: BotRunResult } => {
    transitionBotRunState(state, result.state)
    if (json) {
      console.log(JSON.stringify({ ok: true, ...result }))
    } else {
      console.log(result.message)
    }
    return { exitCode: 0, result }
  }

  if (report.botAction === BOT_ACTIONS.NOOP) {
    return emit(
      emptyResult({
        state: BOT_RUN_STATES.NOOP,
        action: report.botAction,
        dryRun,
        changedFiles: [],
        message: 'No Node.js security updates or upcoming reminders.',
      }),
    )
  }

  if (dryRun || !token || !repo) {
    return emit(dryRunResult(rootDir, report))
  }

  const github = deps.github ?? createDefaultGitHub(token)
  const git = deps.git ?? defaultGit

  if (
    report.botAction === BOT_ACTIONS.SET_REMINDER ||
    report.botAction === BOT_ACTIONS.POLL_RELEASE_DAY
  ) {
    return emit(await runBotReminderOrPolling(github, repo, report, todayIso))
  }

  return emit(
    await runBotOpenPr({
      rootDir,
      repo,
      explicitBase,
      token,
      github,
      git,
      report,
    }),
  )
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(async () => (await runBot()).exitCode, scriptMeta)
}
/* c8 ignore stop */
