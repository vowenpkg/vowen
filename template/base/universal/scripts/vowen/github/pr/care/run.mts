/**
 * @file PR care and feeding, batched: the deterministic executor for tending
 *   a stack of open PRs. Judgment stays out (per code-first-then-ai): this
 *   tool never decides whether a bot finding is real, never writes reply
 *   prose, and never resolves a rebase conflict — it lists, rebases, squashes,
 *   pushes, polls, and collapses, and reports what needs a human or an AI
 *   pass.
 *   Usage (all subcommands take --repo <owner/name> and --checkout <dir>):
 *   pr:care list                      my open PRs + base/check/bot state
 *   pr:care bots <n>                  bot feedback on one PR, classified
 *   pr:care reply <n> --comment-id <id> --body-file <f>
 *   pr:care collapse <n> --comment-id <id> [--review-node <nid>]
 *   pr:care collapse-duplicates <n>   minimize staging-twin bot comments
 *   pr:care rebase [<n> ...]          base-update via local rebase + lease push
 *   pr:care squash <n>                one signed commit on origin/<base>
 *   pr:care checks [<n> ...]          poll to conclusion, report reds
 *   Force pushes and non-keel pushes stay behind their guards — this tool
 *   runs in the operator's session where the grants live; it never relays or
 *   invents an authorization.
 */

import { getScriptArgs } from '../../../process/script-output.mts'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  releaseWorktreeReservation,
  worktreePathFor,
} from '../../../git/worktree.mts'

import { getScriptLogger } from '../../../process/script-output.mts'

import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'

import {
  collectBotFeedback,
  isSecurityAlertBot,
  isStagingDuplicate,
  listReviewThreads,
  minimizeComment,
  replyToReviewComment,
  resolveReviewThread,
} from './bots.mts'
import {
  fetchTrackingSha,
  leaseFlag,
  rebaseAndPush,
  runGit,
  squashToOne,
  trackingRefspec,
  worktreeFor,
} from './branch.mts'
import { checksVerdict, parseChecksOutput, pollChecks } from './checks.mts'
import { ghRestJson, runGh } from './gh.mts'
import {
  clearBotCapabilities,
  discoverCursorCapability,
} from './bot-capabilities.mts'
import { requestCursorReview } from './bot-requests.mts'
import {
  createAutoMergeRunner,
  enableAuthoredAutoMerge,
} from './auto-merge.mts'
import {
  commandStackMerge,
  commandStackMergePlan,
  commandStackMergeStatus,
} from './stack-merge.mts'

import type { ScriptMeta } from '../../../process/main/run.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

const logger = getScriptLogger()

interface CliArgs {
  readonly checkout: string
  readonly flags: Map<string, string>
  readonly numbers: readonly number[]
  readonly repo: string
  readonly subcommand: string
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const flags = new Map<string, string>()
  const numbers: number[] = []
  let subcommand = ''
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg.startsWith('--')) {
      flags.set(arg.slice(2), argv[i + 1] ?? '')
      i += 1
      continue
    }
    if (/^\d+$/.test(arg)) {
      numbers.push(Number(arg))
      continue
    }
    if (!subcommand) {
      subcommand = arg
    }
  }
  return {
    checkout: flags.get('checkout') ?? getEnvValue('PWD') ?? '.',
    flags,
    numbers,
    repo: flags.get('repo') ?? '',
    subcommand,
  }
}

interface OpenPr {
  readonly headRefName: string
  readonly number: number
  readonly title: string
}

async function listMyOpenPrs(repo: string): Promise<readonly OpenPr[]> {
  const { stdout, exitCode } = await runGh([
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'open',
    '--author',
    '@me',
    '--json',
    'number,title,headRefName',
  ])
  if (exitCode !== 0) {
    return []
  }
  try {
    return JSON.parse(stdout) as OpenPr[]
  } catch {
    return []
  }
}

async function headBranch(repo: string, pr: number): Promise<string> {
  const head = await ghRestJson(`repos/${repo}/pulls/${pr}`, '.head.ref')
  return typeof head === 'string' ? head : ''
}

async function commandList(args: CliArgs): Promise<number> {
  const prs = await listMyOpenPrs(args.repo)
  for (let i = 0, { length } = prs; i < length; i += 1) {
    const pr = prs[i]!
    const state = await ghRestJson(
      `repos/${args.repo}/pulls/${pr.number}`,
      '.mergeable_state',
    )
    const feedback = await collectBotFeedback(args.repo, pr.number)
    logger.info(
      `#${pr.number} [${String(state)}] bots=${feedback.comments.length} ${pr.title}`,
    )
  }
  return 0
}

async function commandBots(args: CliArgs): Promise<number> {
  let exit = 0
  for (let i = 0, { length } = args.numbers; i < length; i += 1) {
    const pr = args.numbers[i]!
    const feedback = await collectBotFeedback(args.repo, pr)
    for (const c of feedback.comments.values()) {
      const logins = feedback.comments.map(x => x.author)
      const tag = isStagingDuplicate(c.author, logins)
        ? 'duplicate'
        : isSecurityAlertBot(c.author)
          ? 'human-decision'
          : 'triage'
      logger.info(
        `#${pr} ${c.surface} ${c.author} [${tag}] id=${c.id} node=${c.nodeId}`,
      )
      if (tag === 'triage') {
        exit = 1
      }
    }
  }
  return exit
}

async function botIdentity(
  repo: string,
): Promise<
  { host: string; principal: string; repositoryId: number } | undefined
> {
  const {
    0: id,
    1: principal,
    2: repositoryUrl,
  } = await Promise.all([
    ghRestJson(`repos/${repo}`, '.id'),
    ghRestJson('user', '.login'),
    runGh(['repo', 'view', repo, '--json', 'url']),
  ])
  if (
    typeof id !== 'number' ||
    typeof principal !== 'string' ||
    repositoryUrl.exitCode !== 0
  ) {
    return undefined
  }
  try {
    const url = new URL(
      (JSON.parse(repositoryUrl.stdout) as { url: string }).url,
    )
    return { host: url.host, principal, repositoryId: id }
  } catch {
    return undefined
  }
}

async function commandBotCapabilities(args: CliArgs): Promise<number> {
  if (args.flags.has('clear')) {
    await clearBotCapabilities()
    logger.info('bot capability cache cleared')
    return 0
  }
  const pr = args.numbers[0]
  if (!pr) {
    logger.fail('bot-capabilities needs a PR number or --clear.')
    return 1
  }
  const identity = await botIdentity(args.repo)
  if (!identity) {
    logger.fail(
      'bot-capabilities could not resolve GitHub repository and credential identity; support is unknown.',
    )
    return 1
  }
  const capability = await discoverCursorCapability(args.repo, identity, pr, {
    refresh: args.flags.has('refresh'),
  })
  logger.info(
    `Cursor: ${capability.state}; authorization=${capability.authorization}; automatic=${capability.automatic}; trigger=${capability.trigger ?? 'none'}`,
  )
  for (const evidence of capability.evidence) {
    logger.info(`evidence: ${evidence}`)
  }
  return capability.state === 'unknown' ? 1 : 0
}

async function readBotReviewRequest(
  args: CliArgs,
  pr: number,
): Promise<{
  readonly identity:
    | { host: string; principal: string; repositoryId: number }
    | undefined
  readonly baseSha: string
  readonly headSha: string
  readonly mergeBaseSha: string
  readonly state: string
  readonly draft: boolean
}> {
  const identity = await botIdentity(args.repo)
  const pull = (await ghRestJson(
    `repos/${args.repo}/pulls/${pr}`,
    '.',
    runGh,
  )) as
    | {
        base?: { sha?: string | undefined } | undefined
        draft?: boolean | undefined
        head?: { sha?: string | undefined } | undefined
        state?: string | undefined
      }
    | undefined
  const baseSha = pull?.base?.sha ?? ''
  const headSha = pull?.head?.sha ?? ''
  const mergeBaseSha =
    baseSha && headSha
      ? String(
          (await ghRestJson(
            `repos/${args.repo}/compare/${baseSha}...${headSha}`,
            '.merge_base_commit.sha',
          )) ?? '',
        )
      : ''
  return {
    identity,
    baseSha,
    headSha,
    mergeBaseSha,
    state: pull?.state ?? '',
    draft: pull?.draft === true,
  }
}

function reportBotReviewState(
  pr: number,
  request: Awaited<ReturnType<typeof readBotReviewRequest>>,
): number | undefined {
  if (request.state !== 'open') {
    logger.info(`#${pr} is not open; Cursor review was not requested.`)
    return 0
  }
  if (request.draft) {
    logger.info(
      `#${pr} is a draft; Cursor review remains pending until it is ready.`,
    )
    return 0
  }
  if (
    !request.identity ||
    !request.baseSha ||
    !request.headSha ||
    !request.mergeBaseSha
  ) {
    logger.fail(
      `#${pr}: revision or GitHub identity unavailable; review request not sent.`,
    )
    return 1
  }
  return undefined
}

async function commandBotReview(args: CliArgs): Promise<number> {
  const pr = args.numbers[0]
  if (!pr) {
    logger.fail('bot-review needs a PR number.')
    return 1
  }
  const request = await readBotReviewRequest(args, pr)
  const stateResult = reportBotReviewState(pr, request)
  if (stateResult !== undefined) {
    return stateResult
  }
  const identity = request.identity!
  const capability = await discoverCursorCapability(args.repo, identity, pr, {
    refresh: args.flags.has('refresh'),
  })
  const dryRun = args.flags.has('dry-run')
  const receipt = await requestCursorReview({
    capability,
    dryRun,
    identity,
    baseSha: request.baseSha,
    headSha: request.headSha,
    mergeBaseSha: request.mergeBaseSha,
    pr,
    repo: args.repo,
  })
  logger.info(`#${pr} Cursor review: ${receipt.state} at ${receipt.headSha}`)
  if (receipt.limitation) {
    logger.info(`evidence gap: ${receipt.limitation}`)
  }
  if (
    dryRun &&
    receipt.state === 'unknown' &&
    capability.state === 'supported' &&
    capability.authorization === 'supported'
  ) {
    logger.info(`dry-run: would post ${capability.trigger}`)
  }
  return receipt.state === 'failed' || receipt.state === 'unknown' ? 1 : 0
}

async function commandReply(args: CliArgs): Promise<number> {
  const pr = args.numbers[0]
  const commentId = Number(args.flags.get('comment-id') ?? '')
  const bodyFile = args.flags.get('body-file') ?? ''
  if (!pr || !commentId || !bodyFile) {
    logger.fail('reply needs <pr>, --comment-id, and --body-file.')
    return 1
  }
  const { 0: author, 1: viewer } = await Promise.all([
    ghRestJson(`repos/${args.repo}/pulls/${pr}`, '.user.login'),
    ghRestJson('user', '.login'),
  ])
  if (typeof author !== 'string' || typeof viewer !== 'string') {
    logger.fail(`#${pr}: could not verify PR authorship; reply not posted.`)
    return 1
  }
  if (author.toLowerCase() === viewer.toLowerCase()) {
    logger.fail(
      `#${pr}: own-PR review replies are not posted; fix and push the change locally.`,
    )
    return 1
  }
  const body = readFileSync(path.resolve(bodyFile), 'utf8').trim()
  const ok = await replyToReviewComment(args.repo, pr, commentId, body)
  logger.info(ok ? 'replied' : 'reply failed')
  return ok ? 0 : 1
}

async function commandCollapse(args: CliArgs): Promise<number> {
  const pr = args.numbers[0]
  const commentId = Number(args.flags.get('comment-id') ?? '')
  if (!pr || !commentId) {
    logger.fail('collapse needs <pr> and --comment-id.')
    return 1
  }
  const prNodeId = await ghRestJson(
    `repos/${args.repo}/pulls/${pr}`,
    '.node_id',
  )
  if (typeof prNodeId !== 'string') {
    logger.fail('could not resolve the PR node id.')
    return 1
  }
  const threads = await listReviewThreads(prNodeId)
  const thread = threads.find(
    t => !t.isResolved && t.firstCommentId === commentId,
  )
  let ok = true
  if (thread) {
    ok = (await resolveReviewThread(thread.threadId)) && ok
  }
  const reviewNode = args.flags.get('review-node')
  if (reviewNode) {
    ok = (await minimizeComment(reviewNode, 'RESOLVED')) && ok
  }
  logger.info(ok ? 'collapsed' : 'collapse incomplete')
  return ok ? 0 : 1
}

async function commandCollapseDuplicates(args: CliArgs): Promise<number> {
  let exit = 0
  for (let i = 0, { length } = args.numbers; i < length; i += 1) {
    const pr = args.numbers[i]!
    const feedback = await collectBotFeedback(args.repo, pr)
    const logins = feedback.comments.map(c => c.author)
    for (const c of feedback.comments.values()) {
      if (!isStagingDuplicate(c.author, logins) || !c.nodeId) {
        continue
      }
      const ok = await minimizeComment(c.nodeId, 'DUPLICATE')
      logger.info(
        `#${pr} ${c.author} id=${c.id}: ${ok ? 'minimized' : 'failed'}`,
      )
      if (!ok) {
        exit = 1
      }
    }
  }
  return exit
}

async function commandRebase(args: CliArgs): Promise<number> {
  const base = args.flags.get('base') ?? (await defaultBranch(args.checkout))
  await runGit(args.checkout, ['fetch', 'origin', base])
  const targets = args.numbers.length
    ? args.numbers
    : (await listMyOpenPrs(args.repo)).map(pr => pr.number)
  let exit = 0
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const pr = targets[i]!
    const branch = await headBranch(args.repo, pr)
    if (!branch) {
      logger.fail(`#${pr}: no head branch resolved.`)
      exit = 1
      continue
    }
    const scratchDir = worktreePathFor(`pr-care-${pr}`)
    try {
      const result = await rebaseAndPush({
        base,
        branch,
        checkout: args.checkout,
        scratchDir,
      })
      logger.info(`#${pr} ${branch}: ${result.outcome} — ${result.detail}`)
      if (result.outcome === 'conflict-skipped') {
        exit = 1
      }
    } finally {
      releaseWorktreeReservation(scratchDir)
    }
  }
  return exit
}

async function commandSquash(args: CliArgs): Promise<number> {
  const pr = args.numbers[0]
  if (!pr) {
    logger.fail('squash needs a PR number.')
    return 1
  }
  const base = args.flags.get('base') ?? (await defaultBranch(args.checkout))
  const branch = await headBranch(args.repo, pr)
  const title = await ghRestJson(`repos/${args.repo}/pulls/${pr}`, '.title')
  const scratchDir = worktreePathFor(`pr-care-squash-${pr}`)
  try {
    await runGit(args.checkout, ['fetch', 'origin', base])
    const fetched = await runGit(args.checkout, [
      'fetch',
      'origin',
      trackingRefspec(branch),
    ])
    if (fetched.exitCode !== 0) {
      logger.fail(`#${pr} ${branch}: PR branch could not be fetched`)
      return 1
    }
    let dir = await worktreeFor(args.checkout, branch)
    let scratch = false
    if (!dir) {
      const remote = await runGit(args.checkout, [
        'rev-parse',
        `refs/remotes/origin/${branch}`,
      ])
      const local = await runGit(args.checkout, [
        'rev-parse',
        `refs/heads/${branch}`,
      ])
      if (
        remote.exitCode !== 0 ||
        (local.exitCode === 0 && local.stdout.trim() !== remote.stdout.trim())
      ) {
        logger.fail(`#${pr} ${branch}: local PR branch differs from origin`)
        return 1
      }
      const added = await runGit(args.checkout, [
        'worktree',
        'add',
        '--force',
        '-B',
        branch,
        scratchDir,
        `origin/${branch}`,
      ])
      if (added.exitCode !== 0) {
        logger.fail(`#${pr} ${branch}: could not create a PR branch worktree`)
        return 1
      }
      dir = scratchDir
      scratch = true
    }
    try {
      const status = await runGit(dir, ['status', '--porcelain'])
      if (status.exitCode !== 0 || status.stdout.trim()) {
        logger.fail(
          `#${pr} ${branch}: PR branch worktree has uncommitted changes`,
        )
        return 1
      }
      const minted = await squashToOne({
        base,
        branch,
        dir,
        message: typeof title === 'string' ? title : branch,
      })
      logger.info(`#${pr} ${branch}: ${minted.detail}`)
      if (!minted.sha) {
        return 1
      }
      const lease = await fetchTrackingSha(args.checkout, branch)
      logger.info(
        `push it with: git push ${lease ? leaseFlag(branch, lease) : '<fresh-lease>'} origin ${branch}`,
      )
      return 0
    } finally {
      if (scratch) {
        await runGit(args.checkout, [
          'worktree',
          'remove',
          '--force',
          scratchDir,
        ])
      }
    }
  } finally {
    releaseWorktreeReservation(scratchDir)
  }
}

async function defaultBranch(checkout: string): Promise<string> {
  const originHead = await runGit(checkout, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'refs/remotes/origin/HEAD',
  ])
  if (originHead.exitCode === 0 && originHead.stdout.trim()) {
    return originHead.stdout.trim().replace(/^origin\//u, '')
  }
  const main = await runGit(checkout, [
    'show-ref',
    '--verify',
    '--quiet',
    'refs/remotes/origin/main',
  ])
  return main.exitCode === 0 ? 'main' : 'master'
}

async function commandChecks(args: CliArgs): Promise<number> {
  const targets = args.numbers.length
    ? args.numbers
    : (await listMyOpenPrs(args.repo)).map(pr => pr.number)
  let exit = 0
  for (let i = 0, { length } = targets; i < length; i += 1) {
    const pr = targets[i]!
    const verdict = args.flags.has('wait')
      ? await pollChecks({ pr, repo: args.repo })
      : checksVerdict(
          parseChecksOutput(
            (await runGh(['pr', 'checks', String(pr), '--repo', args.repo]))
              .stdout,
          ),
        )
    const summary = verdict.failing.length
      ? `FAILING: ${verdict.failing.join(', ')}`
      : verdict.settled
        ? 'green'
        : `pending: ${verdict.pending.join(', ')}`
    logger.info(`#${pr}: ${summary}`)
    if (verdict.failing.length > 0) {
      exit = 1
    }
  }
  return exit
}

async function commandStackMergePlanCli(args: CliArgs): Promise<number> {
  const pullRequest = args.numbers[0]
  if (!pullRequest) {
    logger.fail('merge-plan needs a PR number.')
    return 1
  }
  return commandStackMergePlan(args.repo, pullRequest)
}

async function commandStackMergeCli(args: CliArgs): Promise<number> {
  const pullRequest = args.numbers[0]
  if (!pullRequest) {
    logger.fail('merge needs a PR number.')
    return 1
  }
  return commandStackMerge(args.repo, pullRequest, args.flags)
}

async function commandStackMergeStatusCli(args: CliArgs): Promise<number> {
  const pullRequest = args.numbers[0]
  if (!pullRequest) {
    logger.fail('merge-status needs a PR number.')
    return 1
  }
  return commandStackMergeStatus(args.repo, pullRequest, args.flags)
}

async function commandAutoMerge(args: CliArgs): Promise<number> {
  const org = args.flags.get('org') ?? ''
  if (!/^[A-Za-z0-9-]+$/u.test(org)) {
    logger.fail('auto-merge needs --org <organization>.')
    return 1
  }
  const results = await enableAuthoredAutoMerge(
    org,
    createAutoMergeRunner(runGh),
  )
  let exit = 0
  for (const result of results) {
    logger.info(
      result.number
        ? `${result.repository}#${result.number}: ${result.status} - ${result.detail}`
        : `${result.repository}: ${result.status} - ${result.detail}`,
    )
    if (result.status === 'failed') {
      exit = 1
    }
  }
  return exit
}

const SUBCOMMANDS: Readonly<
  Record<string, (args: CliArgs) => Promise<number>>
> = {
  __proto__: null,
  'auto-merge': commandAutoMerge,
  'bot-capabilities': commandBotCapabilities,
  'bot-review': commandBotReview,
  bots: commandBots,
  checks: commandChecks,
  collapse: commandCollapse,
  'collapse-duplicates': commandCollapseDuplicates,
  list: commandList,
  merge: commandStackMergeCli,
  'merge-plan': commandStackMergePlanCli,
  'merge-status': commandStackMergeStatusCli,
  rebase: commandRebase,
  reply: commandReply,
  squash: commandSquash,
} as unknown as Record<string, (args: CliArgs) => Promise<number>>

export async function runPrCare(argv: readonly string[]): Promise<number> {
  const args = parseCliArgs(argv)
  if (args.subcommand !== 'auto-merge' && !args.repo) {
    logger.fail(
      'What: no --repo. Where: pr:care argv. Saw: missing owner/name. Fix: pass --repo <owner/name>.',
    )
    return 1
  }
  const command = SUBCOMMANDS[args.subcommand]
  if (!command) {
    logger.fail(
      `What: unknown subcommand. Where: pr:care argv. Saw: '${args.subcommand}'. Fix: one of ${Object.keys(SUBCOMMANDS).join(', ')}.`,
    )
    return 1
  }
  return command(args)
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'cares for open PRs: updates bases, squashes commits, handles feedback, checks readiness, and merges',
  help: `Usage: pnpm run pr:care <subcommand> [--repo <owner/name>] [--checkout <dir>]

  list                     my open PRs + base/check/bot state
  bots <n>                 bot feedback on one PR, classified
  bot-capabilities <n> [--refresh] | --clear
  bot-review <n> [--refresh] [--dry-run] request or plan Cursor review
  auto-merge --org <org>  enable auto-merge on authored open PRs
  reply <n> --comment-id <id> --body-file <f>
  collapse <n> --comment-id <id> [--review-node <nid>]
  collapse-duplicates <n>  minimize staging-twin bot comments
  rebase [<n> ...]         base-update via local rebase + lease push
  squash <n>               one signed commit on origin/<base>
  checks [<n> ...]         poll to conclusion, report reds
  merge-plan <n>           inspect requirements for the stack prefix
  merge <n> --expected-head <sha> --merge-method <method>
                           submit a protected asynchronous stack merge
  merge-status <n> --uuid <uuid>
                           read pending, enqueued, merged, or failed state`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; only runs when node executes this file as the process entry, never under the in-process test runner */
if (isMainModule(import.meta.url)) {
  runMain(() => runPrCare(getScriptArgs()), SCRIPT_META)
}
/* c8 ignore stop */
