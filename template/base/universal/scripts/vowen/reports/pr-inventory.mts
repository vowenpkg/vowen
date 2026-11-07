#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { errorMessage } from '@fleet/lib-stable/errors/message'

import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'
import { getScriptLogger } from '../process/script-output.mts'
import { reportHref } from '../reports/url.mts'
import { keelReportPath } from '../spend/report/path.mts'
import { ensureReportsServer } from '../serve/reports.mts'

const logger = getScriptLogger()
const DEFAULT_ORGANIZATION = 'example-org'
const REPORT_DIRECTORY = 'pr-inventory'

interface InventoryRow extends Record<string, unknown> {
  repo?: string | undefined
  number?: number | undefined
  title?: string | undefined
  url?: string | undefined
  sha?: string | undefined
  base?: string | undefined
  state?: string | undefined
  merged?: boolean | undefined
  ci?: string | undefined
  action?: string | undefined
  checks?: CheckRow[] | undefined
  approvals?: string[] | undefined
  unresolved?: number | undefined
  feedback?: FeedbackRow[] | undefined
}

interface CheckRow extends Record<string, unknown> {
  name?: string | undefined
  state?: string | undefined
  url?: string | undefined
}

interface FeedbackRow extends Record<string, unknown> {
  path?: string | undefined
  url?: string | null | undefined
}

interface InventoryDocument extends Record<string, unknown> {
  rows?: InventoryRow[] | undefined
  observedAt?: string | undefined
  refreshObservedAt?: string | undefined
  refreshSummary?: Record<string, unknown> | undefined
}

interface ObservationDocument extends Record<string, unknown> {
  observedAt?: string | undefined
  rows?: InventoryRow[] | undefined
}

export function escapeHtml(value: unknown): string {
  const escaped = String(value ?? 'Unknown')
  return escaped.replace(/[&<>"']/gu, character => {
    switch (character) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

function valueString(value: unknown, fallback = 'Unknown'): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

function valueNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function valueRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function valueRows(value: unknown): InventoryRow[] {
  return Array.isArray(value) ? (value as InventoryRow[]) : []
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: 'base' }),
  )
}

function mergeObservations(
  inventory: InventoryDocument,
  observations: ObservationDocument,
): InventoryDocument {
  const inventoryRows = valueRows(inventory.rows)
  const observationRows = valueRows(observations.rows)
  const byKey = new Map(
    inventoryRows.map(row => [`${row.repo}#${row.number}`, row] as const),
  )
  for (const observation of observationRows) {
    const key = `${observation.repo}#${observation.number}`
    const row = byKey.get(key)
    if (!row) {
      continue
    }
    const previousSha = row.sha
    const nextSha = observation.sha
    if (previousSha !== nextSha && typeof nextSha === 'string') {
      const history = Array.isArray(row.history)
        ? (row.history as Array<Record<string, unknown>>)
        : []
      row.history = [
        ...history,
        {
          sha: row.sha,
          ci: row.ci,
          action: row.action,
          state: row.state,
          base: row.base,
          ciObservedAt: row.ciObservedAt,
        },
      ]
      row.reviewEvidenceStale = true
    }
    for (const keyName of [
      'title',
      'url',
      'sha',
      'base',
      'baseSha',
      'state',
      'merged',
      'mergedAt',
      'mergeable',
      'mergeState',
      'draft',
      'ci',
      'action',
      'ciNote',
      'checks',
      'ciJobs',
      'workflowRuns',
      'approvals',
      'changes',
      'unresolved',
      'outdated',
      'feedback',
      'reviewEvidenceAt',
      'reviewEvidenceStale',
      'ciObservedAt',
      'currentEvidence',
    ]) {
      if (keyName in observation) {
        row[keyName] = observation[keyName]
      }
    }
    if ('mergeCommitSha' in observation) {
      row.mergeSha = observation.mergeCommitSha
    }
    const evidenceSha =
      typeof observation.headSha === 'string'
        ? observation.headSha
        : observation.sha
    if (
      observation.reviewEvidenceStale === true ||
      observation.sha !== evidenceSha
    ) {
      row.reviewEvidenceStale = true
    } else if (typeof observation.reviewEvidenceAt === 'string') {
      delete row.reviewEvidenceStale
    }
  }
  return {
    ...inventory,
    rows: inventoryRows,
    observedAt: observations.observedAt ?? inventory.observedAt,
    latestVerificationAt:
      observations.observedAt ?? inventory.latestVerificationAt,
  }
}

function priorSnapshot(row: InventoryRow): string {
  const snapshot = valueRecord(row.initialSnapshot)
  if (Object.keys(snapshot).length === 0) {
    return ''
  }
  return `<details><summary>Previous snapshot</summary><p>${escapeHtml(snapshot.sha)}<br>${escapeHtml(snapshot.ci)}</p></details>`
}

function mergedReference(row: InventoryRow, icon: string): string {
  if (!row.merged) {
    return ''
  }
  const mergeSha = valueString(row.mergeSha, '')
  const sha = mergeSha
    ? `<span class="context-label">${escapeHtml(mergeSha)}</span>`
    : ''
  return `<button type="button" class="context-toggle merge-toggle" aria-label="Merged${mergeSha ? ` at ${escapeHtml(mergeSha)}` : ''}" title="${mergeSha ? escapeHtml(mergeSha) : 'Merged'}" aria-expanded="false"><span class="context-icon-frame merge-icon">${icon}</span>${sha}</button>`
}

function checkList(checks: readonly CheckRow[]): string {
  if (checks.length === 0) {
    return ''
  }
  const items = checks
    .map(
      check =>
        `<li><a href="${escapeHtml(check.url ?? '#')}">${escapeHtml(check.name ?? 'Check')}</a>: ${escapeHtml(check.state)}</li>`,
    )
    .join('')
  return `<details><summary>${checks.length} returned checks / jobs</summary><ul>${items}</ul></details>`
}

function feedbackDetails(feedback: readonly FeedbackRow[]): string {
  if (feedback.length === 0) {
    return ''
  }
  const items = feedback
    .map(feedbackRow => {
      const filePath = escapeHtml(feedbackRow.path)
      const url = feedbackRow.url
      return typeof url === 'string' && url.length > 0
        ? `<li><a href="${escapeHtml(url)}">${filePath}</a></li>`
        : `<li>${filePath}</li>`
    })
    .join('')
  return `<details><summary>Feedback locations</summary><ul>${items}</ul></details>`
}

function reviewerLabel(login: string): string {
  return `<span data-github-login="${escapeHtml(login)}">@${escapeHtml(login)}</span>`
}

function reviewLabels(approvals: readonly string[]): string {
  return approvals.map(reviewerLabel).join(', ')
}

function renderReview(row: InventoryRow): string {
  const approvals = Array.isArray(row.approvals) ? row.approvals : []
  const unresolved = valueNumber(row.unresolved)
  const approved =
    approvals.length > 0 && unresolved === 0 && !row.reviewEvidenceStale
  const approvalIcon =
    '<svg class="approval-check" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="7.5" fill="#1a7f37"/><path stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="m4.25 8.1 2.35 2.3 5.1-5.1"/></svg>'
  let review = ''
  if (approved) {
    review = `<ul class="review-facts"><li class="approved-fact">${approvalIcon}<span>${reviewLabels(approvals)}</span></li></ul>`
  } else if (
    row.reviewEvidenceStale ||
    approvals.length > 0 ||
    unresolved > 0
  ) {
    const state = row.reviewEvidenceStale
      ? 'Review state needs refresh after head change'
      : reviewLabels(approvals)
    const unresolvedLine =
      unresolved > 0
        ? `<li>${unresolved} unresolved threads at review snapshot</li>`
        : ''
    review = `<ul class="review-facts"><li>${state}</li>${unresolvedLine}</ul>`
  }
  review += feedbackDetails(Array.isArray(row.feedback) ? row.feedback : [])
  return review
}

function reviewerPicker(row: InventoryRow): string {
  const approvals = Array.isArray(row.approvals) ? row.approvals : []
  const approved =
    approvals.length > 0 &&
    valueNumber(row.unresolved) === 0 &&
    !row.reviewEvidenceStale
  if (row.merged || approved) {
    return ''
  }
  return `<div class="review-picker"><label for="reviewer-${valueNumber(row.number)}">Request review from</label><select id="reviewer-${valueNumber(row.number)}" class="reviewer-input" aria-label="Reviewer for ${escapeHtml(row.repo)} #${valueNumber(row.number)}"><option value="developer-surfaces">Whole developer-surfaces team</option></select><button type="button" class="request-review" aria-label="Request review for ${escapeHtml(row.repo)} #${valueNumber(row.number)}" title="Request review" data-repo="${escapeHtml(row.repo)}" data-number="${valueNumber(row.number)}">➤</button><span class="review-status" aria-live="polite"></span></div>`
}

function rowReadiness(row: InventoryRow): number {
  const approved =
    (Array.isArray(row.approvals) ? row.approvals.length : 0) > 0 &&
    valueNumber(row.unresolved) === 0 &&
    !row.reviewEvidenceStale
  if (approved && (row.ci === 'Failing' || row.mergeable === false)) {
    return 5
  }
  if (approved && row.ci === 'Reported checks pass') {
    return 4
  }
  if (approved) {
    return 3
  }
  if (
    row.mergeable === true &&
    valueNumber(row.unresolved) === 0 &&
    row.ci === 'Reported tests pass'
  ) {
    return 1
  }
  if (
    row.mergeable === true &&
    valueNumber(row.unresolved) === 0 &&
    row.ci === 'Reported checks pass'
  ) {
    return 2
  }
  return 3
}

function renderRow(
  row: InventoryRow,
  refreshAt: string,
  mergeIconSvg: string,
  branchIconSvg: string,
): string {
  const repo = valueString(row.repo)
  const number = valueNumber(row.number)
  const ci = valueString(row.ci)
  const approvals = Array.isArray(row.approvals) ? row.approvals : []
  const checks = Array.isArray(row.checks) ? row.checks : []
  const evidenceAt = valueString(row.ciObservedAt, refreshAt)
  const base = `${row.mergeable === false ? 'Conflicts · ' : ''}${escapeHtml(row.base)}`
  const approved =
    approvals.length > 0 &&
    valueNumber(row.unresolved) === 0 &&
    !row.reviewEvidenceStale
  const readyToMerge =
    approved &&
    row.mergeable === true &&
    ci === 'Reported tests pass' &&
    !row.merged
  const icon =
    '<svg class="external-link-icon" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M9 2.75h4.25V7M13 3 7.5 8.5M12 9.25v3A1.75 1.75 0 0 1 10.25 14h-6.5A1.75 1.75 0 0 1 2 12.25v-6.5A1.75 1.75 0 0 1 3.75 4h3"/></svg>'
  const badge =
    ci === 'Failing'
      ? 'bad'
      : ci === 'Merged'
        ? 'merged'
        : ci === 'Reported tests pass'
          ? 'tests-pass'
          : ci === 'Reported checks pass'
            ? 'checks-pass'
            : ''
  const badgeLabel =
    ci === 'Reported tests pass'
      ? '✓ Tests pass'
      : ci === 'Reported checks pass'
        ? '✓ Checks pass · tests unverified'
        : ci
  const note = valueString(
    row.ciNote,
    'See returned checks and evidence limits.',
  )
  const search = [repo, number, row.title, row.base, row.headRef]
    .map(value => String(value ?? ''))
    .join(' ')
    .toLowerCase()
  const snapshot = row.merged ? '' : priorSnapshot(row)
  const marker = readyToMerge
    ? '<p class="merge-ready-label">Ready to merge</p>'
    : ''
  const octocat =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><rect x=".5" y=".5" width="23" height="23" rx="4" fill="#fff" stroke="#d4d4d8"/><path transform="translate(3 3) scale(.75)" fill="#18181b" d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"/></svg>'
  const context = `<div class="row-context"><button type="button" class="context-toggle" aria-label="Repository ${escapeHtml(repo)}" title="${escapeHtml(repo)}" aria-expanded="false"><span class="context-icon-frame">${octocat}</span><span class="context-label">${escapeHtml(repo)}</span></button><button type="button" class="context-toggle branch-toggle" aria-label="Base branch ${escapeHtml(base)}" title="${escapeHtml(base)}" aria-expanded="false"><span class="context-icon-frame">${branchIconSvg}</span><span class="context-label">${base}</span></button>${mergedReference(row, mergeIconSvg)}</div>`
  return `<tr data-readiness="${rowReadiness(row)}" data-cohort="${escapeHtml(row.cohort ?? '')}" data-merged="${row.merged ? 'true' : 'false'}" data-ci="${escapeHtml(row.merged ? '' : ci)}" data-search="${escapeHtml(search)}"><td>${context}<a class="pr-link" href="${escapeHtml(row.url)}" target="_blank" rel="noopener noreferrer"><strong>#${number} ${escapeHtml(row.title)}</strong>${icon}</a>${row.merged ? '' : `<br><code>${escapeHtml(String(row.sha ?? '').slice(0, 12))}</code>${snapshot}`}</td><td>${row.merged ? '' : `<span class="pill ${badge}">${escapeHtml(badgeLabel)}</span><p>${escapeHtml(note)}</p><small>Observed ${escapeHtml(evidenceAt)}</small>${checkList(checks)}`}</td><td>${row.merged ? '' : `${renderReview(row)}${marker}${reviewerPicker(row)}`}</td></tr>`
}

function renderCards(
  rows: readonly InventoryRow[],
  inventoryCount: number,
): string {
  const cohort = rows.filter(row => row.cohort === 'original-43')
  const cards: Array<[number, string, string]> = [
    [cohort.length, 'Original cohort · current', 'cohort:original-43'],
    [
      cohort.filter(row => row.ci === 'Pending').length,
      'Cohort pending',
      'ci:Pending',
    ],
    [
      cohort.filter(row => row.ci === 'Failing').length,
      'Cohort failing',
      'ci:Failing',
    ],
    [
      cohort.filter(row => row.ci === 'Tests unverified').length,
      'Cohort tests unverified',
      'ci:Tests unverified',
    ],
    [inventoryCount, `Full inventory · ${inventoryCount} rows`, 'all'],
  ]
  return cards
    .map(
      ([count, label, filter]) =>
        `<button type="button" class="card stat-filter" data-filter="${escapeHtml(filter)}" aria-pressed="false"><strong>${count}</strong>${escapeHtml(label)}</button>`,
    )
    .join('')
}

function renderPage(
  inventory: InventoryDocument,
  observations: ObservationDocument,
  organization: string,
  mergeIconSvg: string,
  branchIconSvg: string,
): string {
  const allRows = valueRows(inventory.rows)
  const rows = allRows.filter(
    row => row.merged === true || row.state === 'open',
  )
  const observedRows = valueRows(observations.rows)
  const refreshAt = valueString(
    inventory.refreshObservedAt,
    valueString(observations.observedAt, valueString(inventory.observedAt)),
  )
  const generatedAt = new Date().toISOString()
  const style = `${DEFAULT_STYLE}${REPORT_LAYOUT_OVERRIDES}${REPORT_LAYOUT_COLUMN_OVERRIDES}${REPORT_ICON_INTERACTION_OVERRIDES}`
  const rowsHtml = rows
    .map(row => renderRow(row, refreshAt, mergeIconSvg, branchIconSvg))
    .join('')
  const refreshSummary = valueRecord(inventory.refreshSummary)
  const evidenceLimits = `<details class="evidence-limits"><summary>Evidence limits</summary><p>Metadata, CI, review, and thread evidence were refreshed for ${observedRows.length} open PRs. ${valueNumber(refreshSummary.noCiAfterRetry)} current heads returned no workflow run or commit status after individual retries. ${valueNumber(refreshSummary.metadataFailures)} metadata reads failed and retain earlier observations. Non-open PR CI and review evidence remains from its previous observation.</p><p>Review and CI evidence applies to the recorded head SHA. Recheck required checks and repository rules before merging. Stack-parent merges and default-branch delivery are distinct.</p></details>`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(organization)} PR delivery report</title><style>${style}${REPORT_STYLE_OVERRIDES}</style><main><p class="meta">${escapeHtml(organization.toUpperCase())} · jdalton · Report generated ${escapeHtml(generatedAt)} · Latest evidence observed ${escapeHtml(observations.observedAt ?? refreshAt)}</p><h1>Pull request delivery report</h1><div class="cards">${renderCards(rows, allRows.length)}</div><div class="controls"><input id="search" aria-label="Search pull requests" placeholder="Search repository, title, number, or branch"><select id="ci" aria-label="Filter CI"><option value="">All CI states</option>${sortedUnique(
    rows.filter(row => row.merged !== true).map(row => valueString(row.ci)),
  )
    .map(value => `<option>${escapeHtml(value)}</option>`)
    .join(
      '',
    )}</select></div><div class="sort-control"><label for="ci-sort">Sort pull requests</label><div class="sort-menu"><button type="button" id="ci-sort" aria-haspopup="listbox" aria-expanded="false" aria-label="Sort pull requests">Merge readiness <span aria-hidden="true">⌄</span></button><div class="sort-options" role="listbox" aria-label="Sort pull requests" hidden><button type="button" role="option" data-value="merge-ready" aria-selected="true">Merge readiness</button><button type="button" role="option" data-value="passing-first" aria-selected="false">Passing CI first</button></div></div></div><p id="count">${rows.length} PRs shown</p><div class="table-wrap"><table><thead><tr><th>Pull request</th><th>CI evidence</th><th>Review snapshot</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>${evidenceLimits}<footer><a href="inventory.json">Full inventory</a> · <a href="inventory-before-delivery.json">Previous inventory snapshot</a> · <a href="action-summary.json">Action summary</a> · <a href="current-observations.json">Current GitHub observations</a></footer></main>${CLIENT_SCRIPT}${PROFILE_SCRIPT}${REVIEWER_LOAD_SCRIPT}</html>`
}

function buildActionSummary(
  rows: readonly InventoryRow[],
): Record<string, unknown> {
  const counts = rows
    .filter(row => row.merged !== true)
    .reduce<Record<string, number>>((result, row) => {
      const ci = valueString(row.ci)
      result[ci] = (result[ci] ?? 0) + 1
      return result
    }, {})
  return { counts }
}

const PROFILE_SCRIPT = `<script>const profileCacheKey="example-org-pr-inventory-profile-names";let profileCache={};const profileRequests=new Map;try{profileCache=JSON.parse(sessionStorage.getItem(profileCacheKey)||"{}");}catch{}async function resolveProfile(login){const key=login.toLowerCase();if(Object.hasOwn(profileCache,key))return profileCache[key];if(profileRequests.has(key))return profileRequests.get(key);const request=(async()=>{try{const response=await fetch("https://api.github.com/users/"+encodeURIComponent(login),{headers:{accept:"application/vnd.github+json"}});if(!response.ok){if(response.status===404){profileCache[key]="";try{sessionStorage.setItem(profileCacheKey,JSON.stringify(profileCache));}catch{}}return "";}const profile=await response.json();const name=typeof profile.name==="string"?profile.name.trim():"";profileCache[key]=name;try{sessionStorage.setItem(profileCacheKey,JSON.stringify(profileCache));}catch{}return name;}catch{return "";}})();profileRequests.set(key,request);return request;}for(const element of document.querySelectorAll("[data-github-login]")){const login=element.dataset.githubLogin;if(login)resolveProfile(login).then(name=>{element.textContent=name?name+" (@"+login+")":"@"+login;});}</script>`

const REVIEWER_LOAD_SCRIPT = `<script>
let reviewerRetryAfter = 0
let reviewerLoadPromise
async function loadReviewers() {
  if (reviewerLoadPromise) return reviewerLoadPromise
  if (Date.now() < reviewerRetryAfter) return
  reviewerLoadPromise = (async () => {
    try {
      const stateResponse = await fetch('/api/review-requests', { cache: 'no-store' })
      if (!stateResponse.ok) throw new Error()
      const state = await stateResponse.json()
      let reviewers = state.reviewers || []
      if (!reviewers.length) {
        const response = await fetch('/api/review-requests', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-review-nonce': state.nonce,
          },
          body: JSON.stringify({ action: 'load-reviewers' }),
        })
        if (!response.ok) throw new Error()
        reviewers = (await response.json()).reviewers || []
      }
      const names = await Promise.all(
        reviewers.map(async login => ({ login, name: await resolveProfile(login) })),
      )
      names.sort((a, b) => (a.name || a.login).localeCompare(b.name || b.login))
      for (const select of document.querySelectorAll('.reviewer-input')) {
        const selected = select.value
        for (const option of select.querySelectorAll('option[data-github-login]')) option.remove()
        for (const { login, name } of names) {
          const option = document.createElement('option')
          option.value = login
          option.dataset.githubLogin = login
          option.textContent = name ? name + ' (@' + login + ')' : '@' + login
          select.append(option)
        }
        select.value = selected
      }
      reviewerRetryAfter = Infinity
    } catch {
      reviewerRetryAfter = Date.now() + 60000
      reviewerLoadPromise = undefined
    }
  })()
  return reviewerLoadPromise
}
for (const select of document.querySelectorAll('.reviewer-input')) {
  select.addEventListener('focus', loadReviewers)
}
</script>`

function renderStylesFallback(): string {
  return `:root{--ink:#18181b;--purple:#6526aa;--line:#dedee3}*{box-sizing:border-box}body{margin:0;background:#fafafa;color:var(--ink);font:15px/1.5 system-ui,sans-serif}main{max-width:1500px;margin:auto;padding:36px 28px}h1{font-size:36px;margin:0}a{color:var(--purple);text-decoration:none}a:hover{text-decoration:underline}:focus-visible{outline:3px solid #9654dc;outline-offset:3px}small,.meta{color:#62626c}.cards{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:12px;margin:26px 0}.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:20px}.card strong{display:block;font-size:32px}.controls{display:flex;gap:12px;flex-wrap:wrap;margin:24px 0 12px}.controls input,.controls select{border:1px solid #d4d4d8;border-radius:8px;padding:10px 12px;font:inherit;background:#fff}.controls input:focus-visible,.controls select:focus-visible{outline:1px solid var(--purple);outline-offset:1px;box-shadow:none}.controls input{flex:1;min-width:240px}.table-wrap{overflow:auto;background:#fff;border:1px solid var(--line);border-radius:12px}table{border-collapse:collapse;width:100%;min-width:1280px}th,td{text-align:left;padding:14px;vertical-align:top;border-bottom:1px solid var(--line)}th{font-size:12px;text-transform:uppercase;letter-spacing:.06em;background:#f4f4f5}.pill{display:inline-block;padding:3px 9px;border-radius:20px;background:#ededf0;font-size:12px}.bad{background:#fff0f0;color:#9e2020}.good{background:#edf8ef;color:#286133}code{font-size:12px;overflow-wrap:anywhere}details{margin-top:9px;font-size:13px}summary{cursor:pointer;color:var(--purple)}ul{padding-left:20px}footer{padding-top:22px;font-size:13px;color:#62626c}@media(max-width:760px){main{padding:22px 14px}h1{font-size:29px}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.controls>*{width:100%}}`
}

const DEFAULT_STYLE = renderStylesFallback()
const REPORT_LAYOUT_OVERRIDES = `html body main .table-wrap table{min-width:1000px}html body main .table-wrap th:nth-child(1),html body main .table-wrap td:nth-child(1){width:54%}html body main .table-wrap th:nth-child(2),html body main .table-wrap td:nth-child(2){width:21%}html body main .table-wrap th:nth-child(3),html body main .table-wrap td:nth-child(3){width:25%}html body main .row-context{flex-wrap:wrap}html body main .context-toggle[aria-expanded="true"] .context-label{max-width:calc(100vw - 80px);white-space:normal;overflow-wrap:anywhere}html body main .table-wrap td .review-picker{width:fit-content;max-width:100%;grid-template-columns:minmax(0,240px) 30px;gap:4px;margin-top:6px;padding:6px}html body main .review-picker select,html body main .review-picker button{height:30px;padding:0 8px}html body main .review-picker button{width:30px;height:30px;font-size:17px}html body main .approval-check{width:14px;height:14px;flex-basis:14px}@media(max-width:760px){html body main .table-wrap td .review-picker{grid-template-columns:minmax(0,195px) 30px;gap:4px;padding:6px}}`
const REPORT_LAYOUT_COLUMN_OVERRIDES = `html body main .table-wrap table{width:100%;min-width:1100px;table-layout:fixed}html body main .table-wrap th:nth-child(1),html body main .table-wrap td:nth-child(1){width:42%}html body main .table-wrap th:nth-child(2),html body main .table-wrap td:nth-child(2){width:28%}html body main .table-wrap th:nth-child(3),html body main .table-wrap td:nth-child(3){width:30%}html body main .review-picker{column-gap:2px}`
const REPORT_ICON_INTERACTION_OVERRIDES = `html body main .row-context{align-items:center;gap:10px}html body main .context-toggle{display:inline-flex;align-items:center;justify-content:flex-start;width:auto;height:24px;min-width:24px;min-height:24px;gap:0;padding:0;color:#18181b;transition:gap .2s ease,box-shadow .2s ease;border:0;border-radius:4px;background:transparent;box-shadow:none;box-sizing:border-box}html body main .context-toggle[aria-expanded="true"]{gap:6px;box-shadow:0 0 0 1px currentColor}html body main .context-toggle.merge-toggle{color:#6f42c1}html body main .context-toggle .context-label{max-width:none;width:0;white-space:nowrap;transition:width .2s ease,opacity .2s ease}html body main .context-toggle[aria-expanded="true"] .context-label{width:var(--label-width);max-width:none;white-space:nowrap;padding-right:4px} @media(prefers-reduced-motion:reduce){html body main .context-toggle,html body main .context-toggle .context-label{transition:none}}html body main .context-icon-frame,html body main .context-icon-frame svg{display:block;width:24px;height:24px;min-width:24px;min-height:24px;flex:0 0 24px;margin:0;padding:0;border:0;background:transparent;box-shadow:none;box-sizing:border-box}html body main .context-toggle:hover .context-icon-frame{filter:brightness(.92)}html body main .context-toggle:focus-visible{outline:1px solid #7e22ce;outline-offset:2px}html body main .merge-toggle .context-label{font:500 12px/1.4 ui-monospace,monospace}html body main .review-picker select:focus-visible{outline:1px solid #7e22ce;outline-offset:0}`
const REPORT_STYLE_OVERRIDES = `.cards{grid-template-columns:repeat(5,minmax(0,1fr))}.card{width:100%;color:inherit;text-align:left;font:inherit;cursor:pointer}.card:hover,.card[aria-pressed="true"]{border-color:#9654dc;box-shadow:0 0 0 2px rgb(101 38 170 / 12%)}table{table-layout:fixed;min-width:1100px}.table-wrap{max-width:100%}th:nth-child(1),td:nth-child(1){width:38%}th:nth-child(2),td:nth-child(2){width:30%}th:nth-child(3),td:nth-child(3){width:32%}td:first-child{min-width:0;max-width:none;overflow-wrap:anywhere}.row-context{display:flex;align-items:center;gap:10px;margin:0 0 6px;color:#71717a}.context-toggle{display:inline-flex;align-items:center;gap:5px;min-width:24px;max-width:100%;padding:2px 0;border:0;background:transparent;color:inherit;font:500 12px/1.4 system-ui,sans-serif;cursor:pointer}.context-toggle:hover{color:#18181b}.context-toggle:focus-visible{border-radius:3px;outline:2px solid #7e22ce;outline-offset:2px}.context-toggle svg{flex:0 0 auto}.context-label{max-width:0;overflow:hidden;opacity:0;white-space:nowrap;transition:max-width .18s ease,opacity .12s ease}.context-toggle[aria-expanded="true"] .context-label{max-width:240px;opacity:1}.branch-toggle[aria-expanded="true"] .context-label{max-width:180px}.review-picker{display:grid;grid-template-columns:minmax(0,250px) 34px;justify-content:start;align-items:center;gap:8px;margin-top:12px;padding:12px;border:1px solid #e4e4e7;border-radius:10px;background:#fff}.review-picker label,.review-status{grid-column:1/-1}.review-picker label{font-size:13px;font-weight:500}.review-picker select,.review-picker button{min-width:0;height:36px;border-radius:8px;padding:0 10px;font:500 13px/1 system-ui,sans-serif}.review-picker select{width:100%;border:1px solid #d4d4d8;background:#fff;color:#18181b}.review-picker button{width:34px;height:34px;padding:0;border:0;border-radius:50%;background:#18181b;color:#fff;cursor:pointer;font-size:18px}.review-picker button:focus-visible,.review-picker select:focus-visible{outline:2px solid #7e22ce;outline-offset:2px}.review-status{color:#286133;font-size:12px}.review-facts{display:grid;gap:6px;margin:0 0 10px;padding:0;list-style:none}.review-facts li{display:flex;align-items:center;gap:8px}.review-facts .approved-fact{color:#166534;font-weight:600}.approval-check{display:block;width:8px;height:8px;flex:0 0 8px}.pill.tests-pass{background:#15803d;color:#fff;font-weight:700}.pill.checks-pass{background:#dcfce7;color:#166534;font-weight:700}.pill.merged{background:#f3e8ff;color:#6b21a8;font-weight:600}.sort-control{display:flex;align-items:center;gap:12px;margin:12px 0 16px}.sort-control label{font-size:14px;font-weight:500}.sort-menu{position:relative;flex:0 1 250px}.sort-menu>button,.sort-options button{border:1px solid #d4d4d8;border-radius:8px;background:#fff;padding:8px 12px;font:500 14px system-ui,sans-serif}.sort-menu>button{display:flex;width:100%;justify-content:space-between;cursor:pointer}.sort-options{position:absolute;z-index:20;top:calc(100% + 5px);width:100%;padding:4px;border:1px solid #e4e4e7;border-radius:8px;background:#fff;box-shadow:0 8px 20px #0002}.sort-options[hidden]{display:none}.sort-options button{display:block;width:100%;border:0;text-align:left;cursor:pointer}.sort-options button[aria-selected="true"]{background:#f4f4f5}.evidence-limits{margin-top:24px;color:#71717a;font-size:12px}.evidence-limits summary{width:max-content;color:#71717a}.merge-ready-label{margin:10px 0;color:#166534;font-weight:600}.pr-link{display:inline-flex;align-items:baseline;gap:5px}.external-link-icon{flex:0 0 auto}@media(max-width:760px){.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.table-wrap{max-width:calc(100vw - 40px)}.sort-control{align-items:flex-start;flex-direction:column;gap:6px}.sort-menu{width:100%;max-width:280px}.review-picker{grid-template-columns:minmax(0,250px) 34px;gap:8px;padding:10px}}@media(prefers-reduced-motion:reduce){.context-label{transition:none}}html body main .controls select,html body main .sort-menu>button{appearance:none;height:36px;border:1px solid #d4d4d8;border-radius:8px;padding:8px 36px 8px 12px;background-color:#fff;background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 16\'%3E%3Cpath d=\'m4 6 4 4 4-4\' fill=\'none\' stroke=\'%2318181b\' stroke-width=\'1.5\' stroke-linecap=\'round\' stroke-linejoin=\'round\'/%3E%3C/svg%3E");background-position:right 12px center;background-size:16px 16px;background-repeat:no-repeat;font:500 14px/18px system-ui,sans-serif;color:#18181b}html body main .sort-menu>button>span{display:none}html body main .controls select:focus-visible,html body main .sort-menu>button:focus-visible,html body main .review-picker select:focus-visible{border-color:#6526aa;outline:1px solid #6526aa;outline-offset:-1px;box-shadow:none}html body main .controls{align-items:center}html body main .controls input{flex:0 1 560px;width:100%;max-width:560px;min-width:0;height:36px;padding:8px 12px;font:400 14px/18px system-ui,sans-serif}html body main .controls input::placeholder{color:#90909a;opacity:1}html body main :is(input,select,button,a,summary):focus-visible:not(:disabled){outline:1px solid #6526aa;outline-offset:-1px;box-shadow:none}html body main .controls input:focus-visible{border-color:#6526aa}`
const CLIENT_SCRIPT = `<script>const controls=["search","ci"].map(id=>document.getElementById(id));let selectedStatFilter="";function filterRows(){const [q,ci]=controls.map(el=>el.value.toLowerCase());let count=0;for(const row of document.querySelectorAll("tbody tr")){row.hidden=!((!selectedStatFilter||selectedStatFilter==="all"||(selectedStatFilter.startsWith("cohort:")&&row.dataset.cohort===selectedStatFilter.slice(7))||(selectedStatFilter.startsWith("ci:")&&row.dataset.ci===selectedStatFilter.slice(3)))&&row.dataset.search.includes(q)&&(!ci||row.dataset.ci.toLowerCase()===ci));if(!row.hidden)count++;}document.getElementById("count").textContent=count+" PRs shown";}controls.forEach(el=>el.addEventListener("input",filterRows));for(const button of document.querySelectorAll(".stat-filter"))button.addEventListener("click",()=>{selectedStatFilter=selectedStatFilter===button.dataset.filter?"":button.dataset.filter;for(const item of document.querySelectorAll(".stat-filter"))item.setAttribute("aria-pressed",String(item.dataset.filter===selectedStatFilter));filterRows();});const originalRows=Array.from(document.querySelectorAll("tbody tr"));const ciSort=document.getElementById("ci-sort");const sortOptions=document.querySelector(".sort-options");const ciSortKey="example-org-pr-inventory-ci-sort";const savedCiSort=localStorage.getItem(ciSortKey);let sortMode=savedCiSort==="passing-first"?savedCiSort:"merge-ready";function closeSortMenu(){sortOptions.hidden=true;ciSort.setAttribute("aria-expanded","false");}function applyCiSort(){const openRows=originalRows.filter(row=>row.dataset.merged!=="true");const mergedRows=originalRows.filter(row=>row.dataset.merged==="true");if(sortMode==="merge-ready"){openRows.sort((a,b)=>Number(a.dataset.readiness)-Number(b.dataset.readiness));}else{const rank=row=>row.dataset.ci==="Reported tests pass"?0:row.dataset.ci==="Reported checks pass"?1:2;openRows.sort((a,b)=>rank(a)-rank(b)||Number(a.dataset.readiness)-Number(b.dataset.readiness));}const body=document.querySelector("tbody");for(const row of [...openRows,...mergedRows])body.append(row);filterRows();}function setSortMode(value){sortMode=value;ciSort.firstChild.textContent=value==="merge-ready"?"Merge readiness ":"Passing CI first ";for(const option of sortOptions.querySelectorAll('[role="option"]'))option.setAttribute("aria-selected",String(option.dataset.value===value));localStorage.setItem(ciSortKey,value);closeSortMenu();applyCiSort();}ciSort.addEventListener("click",()=>{const open=ciSort.getAttribute("aria-expanded")==="true";sortOptions.hidden=open;ciSort.setAttribute("aria-expanded",String(!open));});for(const option of sortOptions.querySelectorAll('[role="option"]'))option.addEventListener("click",()=>setSortMode(option.dataset.value));document.addEventListener("click",event=>{if(!event.target.closest(".sort-menu"))closeSortMenu();});document.addEventListener("keydown",event=>{if(event.key==="Escape")closeSortMenu();});document.addEventListener("click",event=>{const button=event.target.closest(".context-toggle");if(button){const label=button.querySelector(".context-label");if(label)button.style.setProperty("--label-width",(label.scrollWidth+4)+"px");const expanded=button.getAttribute("aria-expanded")==="true";for(const other of document.querySelectorAll(".context-toggle"))if(other!==button)other.setAttribute("aria-expanded","false");button.setAttribute("aria-expanded",String(!expanded));}});applyCiSort();let nonce="";fetch("/api/review-requests",{cache:"no-store"}).then(response=>response.json()).then(data=>{nonce=data.nonce;for(const button of document.querySelectorAll(".request-review")){const request=data.requests.filter(item=>item.repository===button.dataset.repo&&item.prNumber===Number(button.dataset.number)&&item.status==="queued").at(-1);if(request){const box=button.parentElement;const select=box.querySelector(".reviewer-input");select.value=request.reviewerType==="team"?"developer-surfaces":request.reviewer;box.querySelector(".review-status").textContent="Request queued.";}}}).catch(()=>{});for(const button of document.querySelectorAll(".request-review")){button.addEventListener("click",async()=>{const box=button.parentElement;const input=box.querySelector(".reviewer-input");const status=box.querySelector(".review-status");const reviewer=input.value;const reviewerType=reviewer==="developer-surfaces"?"team":"individual";if(reviewerType==="individual"&&!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(reviewer)){status.textContent="Enter a valid GitHub login.";input.focus();return;}if(!nonce){status.textContent="Request service unavailable. Reload the page.";return;}button.disabled=true;status.textContent="Saving request…";try{const response=await fetch("/api/review-requests",{method:"POST",headers:{"content-type":"application/json","x-review-nonce":nonce},body:JSON.stringify({id:crypto.randomUUID(),repository:button.dataset.repo,prNumber:Number(button.dataset.number),reviewerType,reviewer})});const responseText=await response.text();let result;try{result=JSON.parse(responseText);}catch{throw new Error(response.ok?"The request service returned an invalid response.":responseText||"Could not save request.");}if(!response.ok)throw new Error(result.error||"Could not save request");status.textContent=result.duplicate?"Request already queued.":"Request queued.";}catch(error){status.textContent=error.message||"Could not save request.";}finally{button.disabled=false;}});}</script>`

export async function main(): Promise<number> {
  const organization = DEFAULT_ORGANIZATION
  const target = keelReportPath(`${REPORT_DIRECTORY}/${organization}`)
  const directory = path.dirname(target)
  const inventoryPath = path.join(directory, 'inventory.json')
  const observationsPath = path.join(directory, 'current-observations.json')
  let inventory: InventoryDocument
  let observations: ObservationDocument
  let mergeIconSvg = ''
  let branchIconSvg = ''
  try {
    const {
      0: inventoryText,
      1: observationsText,
      2: mergeIcon,
      3: branchIcon,
    } = await Promise.all([
      readFile(inventoryPath, 'utf8'),
      readFile(observationsPath, 'utf8'),
      readFile(new URL('./merged.svg', import.meta.url), 'utf8'),
      readFile(new URL('./branch.svg', import.meta.url), 'utf8'),
    ])
    inventory = JSON.parse(inventoryText) as InventoryDocument
    observations = JSON.parse(observationsText) as ObservationDocument
    mergeIconSvg = mergeIcon
    branchIconSvg = branchIcon
  } catch (error) {
    logger.fail(
      `Could not read ${inventoryPath} or ${observationsPath}: ${errorMessage(error)}`,
    )
    return 1
  }
  const updatedInventory = mergeObservations(inventory, observations)
  updatedInventory.actionSummary = buildActionSummary(
    valueRows(updatedInventory.rows),
  )
  const html = renderPage(
    updatedInventory,
    observations,
    organization,
    mergeIconSvg,
    branchIconSvg,
  )
  const actionSummaryPath = path.join(directory, 'action-summary.json')
  try {
    await mkdir(directory, { recursive: true })
    await Promise.all([
      writeFile(
        inventoryPath,
        `${JSON.stringify(updatedInventory, null, 2)}\n`,
        'utf8',
      ),
      writeFile(
        actionSummaryPath,
        `${JSON.stringify(updatedInventory.actionSummary, null, 2)}\n`,
        'utf8',
      ),
      writeFile(target, html, 'utf8'),
    ])
  } catch (error) {
    logger.fail(
      `Could not write the ${organization} PR inventory report: ${errorMessage(error)}`,
    )
    return 1
  }
  logger.success(
    `Wrote ${valueRows(updatedInventory.rows).length} inventory rows to ${target}`,
  )
  const served = await ensureReportsServer()
  const href = served ? reportHref(target) : pathToFileURL(target).href
  if (!served) {
    logger.warn(
      'Could not start the reports server. The report file is ready at the local path.',
    )
  }
  logger.log(href)
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'updates and renders a cached GitHub pull request inventory report',
  help: 'Usage: pnpm run report:pr-inventory\nReads the example-org inventory and current observations, then writes a self-contained report.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
