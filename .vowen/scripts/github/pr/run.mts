import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeDeleteSync } from '../../fs/safe.mts'
import { ghRestJson, runGh } from './care/gh.mts'
import type { GhRunner } from './care/gh.mts'
import {
  parseAdminPushDestination,
  readAdminPushDestination,
} from '../admin/push/git.mts'
import { isGitObjectId } from '../../git/object-id.mts'

export const scriptMeta = {
  describe: 'Open, update, and manage GitHub pull requests',
  help: 'Usage: .vowen/scripts/github/pr/run.mts (GitHub PR delivery helpers)',
  intents: [
    'open pull request',
    'create pull request',
    'open pr',
    'create pr',
    'ship pr',
  ],
  replaces: ['gh pr create', 'gh pr edit'],
}

export interface DeliveryPr {
  number: number
  url: string
  headRepo: string
  headRef: string
  headSha: string
  baseRepo: string
  baseRef: string
  changedFiles?: number | undefined
  labels?: readonly string[] | undefined
}

const PR_FILE_COUNT_LIMIT = 60
const PR_FILE_COUNT_BYPASS_LABEL = 'skip-pr-file-count'

export interface DeliveryPrRoute {
  repo: string
  defaultBranch: string
  headRepo: string
  sourceBranch: string
  route: 'admin' | 'pr' | 'blocked'
  prNumber?: number | undefined
  pr?: DeliveryPr | undefined
}

interface DeliveryRepo {
  full_name: string
  default_branch: string
  permissions: { admin: boolean; push: boolean }
}

interface DeliveryPrApi {
  number: number
  html_url: string
  state: string
  head: { ref: string; sha: string; repo: { full_name: string } }
  base: { ref: string; repo: { full_name: string } }
  changed_files?: number | undefined
  labels?: { name?: string | undefined }[] | undefined
}

function deliveryPrError(where: string, saw: string): Error {
  return new Error(
    `Could not resolve delivery. Where: ${where}. Saw: ${saw}; wanted verified permissions and PR identity. Fix: correct the destination or GitHub access and retry.`,
  )
}

export async function readDeliveryDefaultSha(config: {
  route: DeliveryPrRoute
  gh?: GhRunner | undefined
}): Promise<string> {
  const options = { __proto__: null, ...config }
  const { route, gh = runGh } = options
  const value = (await ghRestJson(
    `repos/${route.repo}/git/ref/heads/${encodeURIComponent(route.defaultBranch)}`,
    '.',
    gh,
  )) as
    | {
        object?:
          | { sha?: unknown | undefined; type?: unknown | undefined }
          | undefined
      }
    | undefined
  if (value?.object?.type !== 'commit' || !isGitObjectId(value.object.sha)) {
    throw deliveryPrError(
      route.repo,
      'missing or invalid default branch commit',
    )
  }
  return value.object.sha
}

export function chooseDeliveryRoute(config: {
  admin: boolean
  push: boolean
  sameRepo: boolean
  explicitPr: boolean
}): DeliveryPrRoute['route'] {
  const { admin, push, sameRepo, explicitPr } = config
  if (!push) {
    return 'blocked'
  }
  return admin && sameRepo && !explicitPr ? 'admin' : 'pr'
}

async function readDeliveryRepo(
  repo: string,
  gh: GhRunner,
): Promise<DeliveryRepo> {
  const info = (await ghRestJson(`repos/${repo}`, '.', gh)) as
    | DeliveryRepo
    | undefined
  if (
    !info ||
    typeof info.full_name !== 'string' ||
    info.full_name.toLowerCase() !== repo.toLowerCase() ||
    typeof info.default_branch !== 'string' ||
    !info.default_branch ||
    typeof info.permissions?.admin !== 'boolean' ||
    typeof info.permissions?.push !== 'boolean'
  ) {
    throw deliveryPrError(repo, 'missing or invalid repository permissions')
  }
  return info
}

export function parseDeliveryPr(value: unknown): DeliveryPr {
  const pr = value as DeliveryPrApi | undefined
  if (
    !pr ||
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    pr.state !== 'open' ||
    typeof pr.html_url !== 'string' ||
    typeof pr.head?.repo?.full_name !== 'string' ||
    typeof pr.base?.repo?.full_name !== 'string' ||
    typeof pr.head.ref !== 'string' ||
    typeof pr.base.ref !== 'string' ||
    !isGitObjectId(pr.head.sha)
  ) {
    throw deliveryPrError('pull request', 'closed or malformed PR response')
  }
  const changedFiles =
    typeof pr.changed_files === 'number' &&
    Number.isSafeInteger(pr.changed_files) &&
    pr.changed_files >= 0
      ? pr.changed_files
      : undefined
  const labels = Array.isArray(pr.labels)
    ? pr.labels.flatMap(label =>
        typeof label.name === 'string' ? [label.name] : [],
      )
    : undefined
  return {
    number: pr.number,
    url: pr.html_url,
    headRepo: pr.head.repo.full_name,
    headRef: pr.head.ref,
    headSha: pr.head.sha,
    baseRepo: pr.base.repo.full_name,
    baseRef: pr.base.ref,
    ...(changedFiles === undefined ? {} : { changedFiles }),
    ...(labels === undefined ? {} : { labels }),
  }
}

function matchesDeliveryPr(pr: DeliveryPr, route: DeliveryPrRoute): boolean {
  return (
    pr.headRepo.toLowerCase() === route.headRepo.toLowerCase() &&
    pr.baseRepo.toLowerCase() === route.repo.toLowerCase() &&
    pr.headRef === route.sourceBranch &&
    pr.baseRef === route.defaultBranch
  )
}

export async function findDeliveryPr(
  route: DeliveryPrRoute,
  options: { gh?: GhRunner | undefined } = {},
): Promise<DeliveryPr | undefined> {
  const { gh = runGh } = options
  const endpoint = `repos/${route.repo}/pulls`
  const query = new URLSearchParams({
    state: 'open',
    head: `${route.headRepo.split('/')[0]}:${route.sourceBranch}`,
    base: route.defaultBranch,
    per_page: '100',
  })
  const args =
    route.prNumber === undefined
      ? ['api', `${endpoint}?${query}`, '--paginate', '--slurp']
      : ['api', `${endpoint}/${route.prNumber}`]
  const result = await gh(args)
  if (result.exitCode !== 0) {
    throw deliveryPrError(endpoint, `GitHub exit ${result.exitCode}`)
  }
  const value: unknown = JSON.parse(result.stdout)
  let entries: unknown[]
  if (route.prNumber !== undefined) {
    entries = [value]
  } else {
    if (!Array.isArray(value) || !value.every(Array.isArray)) {
      throw deliveryPrError(endpoint, 'invalid paginated PR response')
    }
    entries = value.flat()
  }
  const matches = entries
    .map(parseDeliveryPr)
    .filter(pr => matchesDeliveryPr(pr, route))
  if (
    matches.length > 1 ||
    (route.prNumber !== undefined && matches.length !== 1)
  ) {
    throw deliveryPrError(endpoint, 'ambiguous or mismatched PR identity')
  }
  return matches[0]
}

export async function resolveDeliveryPrRoute(
  config: {
    cwd: string
    sourceBranch: string
    targetRepo?: string | undefined
    prNumber?: number | undefined
    forcePr?: boolean | undefined
  },
  options: { gh?: GhRunner | undefined } = {},
): Promise<DeliveryPrRoute> {
  const { gh = runGh } = options
  const opts = { __proto__: null, ...config } as typeof config
  const destination = readAdminPushDestination(opts.cwd)
  const headRepo = `${destination.owner}/${destination.repo}`
  const target = parseAdminPushDestination(
    `https://github.com/${opts.targetRepo ?? headRepo}`,
  )
  if (!target || !opts.sourceBranch) {
    throw deliveryPrError(opts.cwd, 'invalid repository or source branch')
  }
  if (
    opts.prNumber !== undefined &&
    (!Number.isSafeInteger(opts.prNumber) || opts.prNumber < 1)
  ) {
    throw deliveryPrError(opts.cwd, 'invalid explicit PR number')
  }
  const repo = `${target.owner}/${target.repo}`
  const sameRepo = repo.toLowerCase() === headRepo.toLowerCase()
  const head = await readDeliveryRepo(headRepo, gh)
  const base = sameRepo ? head : await readDeliveryRepo(repo, gh)
  const route: DeliveryPrRoute = {
    repo: base.full_name,
    defaultBranch: base.default_branch,
    headRepo: head.full_name,
    sourceBranch: opts.sourceBranch,
    route: chooseDeliveryRoute({
      admin: base.permissions.admin,
      push: head.permissions.push,
      sameRepo,
      explicitPr: opts.forcePr === true || opts.prNumber !== undefined,
    }),
    prNumber: opts.prNumber,
  }
  if (route.route === 'pr') {
    if (opts.sourceBranch === head.default_branch) {
      throw deliveryPrError(headRepo, 'PR source is the default branch')
    }
    route.pr = await findDeliveryPr(route, { gh })
    if (route.pr) {
      route.prNumber = route.pr.number
    }
  }
  return route
}

export async function ensureDeliveryPr(
  route: DeliveryPrRoute,
  content: { title: string; body: string },
  options: { gh?: GhRunner | undefined } = {},
): Promise<DeliveryPr> {
  const { gh = runGh } = options
  if (route.route !== 'pr') {
    throw deliveryPrError(route.repo, `route ${route.route}`)
  }
  const existing = await findDeliveryPr(route, { gh })
  if (existing) {
    return await applyFileCountBypassLabel(route, existing, gh)
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-delivery-pr-'))
  try {
    const file = path.join(dir, 'request.json')
    writeFileSync(
      file,
      JSON.stringify({
        title: content.title,
        body: content.body,
        head: `${route.headRepo.split('/')[0]}:${route.sourceBranch}`,
        head_repo: route.headRepo.split('/')[1],
        base: route.defaultBranch,
      }),
      { mode: 0o600 },
    )
    const result = await gh([
      'api',
      `repos/${route.repo}/pulls`,
      '--method',
      'POST',
      '--input',
      file,
    ])
    const created = await findDeliveryPr(route, { gh })
    if (created) {
      return await applyFileCountBypassLabel(route, created, gh)
    }
    throw deliveryPrError(
      route.repo,
      `PR creation exit ${result.exitCode} without a matching open PR`,
    )
  } finally {
    safeDeleteSync(dir)
  }
}

async function applyFileCountBypassLabel(
  route: DeliveryPrRoute,
  pr: DeliveryPr,
  gh: GhRunner,
): Promise<DeliveryPr> {
  if (
    (pr.changedFiles ?? 0) <= PR_FILE_COUNT_LIMIT ||
    pr.labels?.includes(PR_FILE_COUNT_BYPASS_LABEL)
  ) {
    return pr
  }
  const label = await ghRestJson(
    `repos/${route.repo}/labels/${encodeURIComponent(PR_FILE_COUNT_BYPASS_LABEL)}`,
    '.name',
    gh,
  )
  if (label !== PR_FILE_COUNT_BYPASS_LABEL) {
    return pr
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-delivery-pr-label-'))
  try {
    const file = path.join(dir, 'labels.json')
    writeFileSync(
      file,
      JSON.stringify({ labels: [PR_FILE_COUNT_BYPASS_LABEL] }),
      { mode: 0o600 },
    )
    const result = await gh([
      'api',
      `repos/${route.repo}/issues/${pr.number}/labels`,
      '--method',
      'POST',
      '--input',
      file,
    ])
    if (result.exitCode !== 0) {
      throw deliveryPrError(
        `pull request ${pr.number}`,
        `could not apply ${PR_FILE_COUNT_BYPASS_LABEL} (GitHub exit ${result.exitCode})`,
      )
    }
    return {
      ...pr,
      labels: [...(pr.labels ?? []), PR_FILE_COUNT_BYPASS_LABEL],
    }
  } finally {
    safeDeleteSync(dir)
  }
}
