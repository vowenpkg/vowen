import { readFileSync } from 'node:fs'
import process from 'node:process'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import { buildPlanningPageUpdate } from '../planning/edits.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { isJsonRequested, runMain } from '../../process/main/run.mts'

import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'

const logger = getScriptLogger()

export const STATUS_ORDER = ['In Progress', 'In Review', 'Todo'] as const

export type WorkStatus = (typeof STATUS_ORDER)[number]
export type StatusUpdateLayout = 'standup' | 'planning'

export interface StatusPullRequest {
  number: number
  repository: string
}

export interface StatusWorkItem {
  issue?: string | undefined
  pullRequests?: StatusPullRequest[] | undefined
  status: WorkStatus
  summary: string
}

export interface StatusUpdateInput {
  items: StatusWorkItem[]
  planningDocument?:
    | {
        title: string
        url: string
      }
    | undefined
}

export interface RenderStatusUpdateOptions {
  layout?: StatusUpdateLayout | undefined
  personUrl?: string | undefined
}

function issueUrl(issue: string): string {
  return `https://linear.app/example-org/issue/${issue}`
}

function pullRequestUrl(pullRequest: StatusPullRequest): string {
  return `https://github.com/${pullRequest.repository}/pull/${pullRequest.number}`
}

function escapeMarkdown(value: string): string {
  return value.replaceAll('[', '\\[').replaceAll(']', '\\]')
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function linkIssueReferences(
  value: string,
  format: 'markdown' | 'notion',
): string {
  return value.replace(/\b(?:[A-Z]{2,8}-\d+)\b/gu, issue =>
    format === 'markdown'
      ? `[${issue}](${issueUrl(issue)})`
      : `<a href="${issueUrl(issue)}">${issue}</a>`,
  )
}

function validatePlanningDocument(
  value: unknown,
): StatusUpdateInput['planningDocument'] {
  if (value === undefined) {
    return undefined
  }
  if (!isPlainObject(value)) {
    throw new Error('Planning document needs a title and Notion URL.')
  }
  const title = value['title']
  const url = value['url']
  if (
    typeof title !== 'string' ||
    title.trim().length === 0 ||
    typeof url !== 'string' ||
    !url.startsWith('https://app.notion.com/')
  ) {
    throw new Error('Planning document needs a title and Notion URL.')
  }
  return { __proto__: null, title, url } as NonNullable<
    StatusUpdateInput['planningDocument']
  >
}

function validatePullRequest(
  value: unknown,
  itemLabel: string,
): StatusPullRequest {
  if (!isPlainObject(value)) {
    throw new Error(`Item ${itemLabel} has an invalid pull request.`)
  }
  const number = value['number']
  const repository = value['repository']
  if (
    typeof number !== 'number' ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    typeof repository !== 'string' ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)
  ) {
    throw new Error(`Item ${itemLabel} has an invalid pull request.`)
  }
  return { __proto__: null, number, repository } as StatusPullRequest
}

function validatePullRequests(
  value: unknown,
  itemLabel: string,
): StatusPullRequest[] | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value)) {
    throw new Error(`Item ${itemLabel} has an invalid pull request.`)
  }
  return value.map(pullRequest => validatePullRequest(pullRequest, itemLabel))
}

function validateWorkItem(value: unknown, index: number): StatusWorkItem {
  const itemLabel = String(index + 1)
  if (!isPlainObject(value)) {
    throw new Error(`Item ${itemLabel} must be an object.`)
  }
  const issueValue = value['issue']
  const issue = issueValue === undefined ? undefined : issueValue
  if (
    issue !== undefined &&
    (typeof issue !== 'string' || !/^[A-Z]{2,8}-\d+$/u.test(issue))
  ) {
    throw new Error(`Item ${itemLabel} has an invalid Linear identifier.`)
  }
  const summary = value['summary']
  if (typeof summary !== 'string' || summary.trim().length === 0) {
    throw new Error(`Item ${issue ?? itemLabel} needs a summary.`)
  }
  const statusValue = value['status']
  const status = STATUS_ORDER.find(candidate => candidate === statusValue)
  if (!status) {
    throw new Error(`Item ${issue ?? itemLabel} has an unsupported status.`)
  }
  const pullRequests = validatePullRequests(
    value['pullRequests'],
    issue ?? itemLabel,
  )
  if (!issue && !pullRequests?.length) {
    throw new Error(`Item ${itemLabel} needs a Linear issue or pull request.`)
  }
  return {
    __proto__: null,
    issue,
    pullRequests,
    status,
    summary,
  } as StatusWorkItem
}

function validateInput(value: unknown): StatusUpdateInput {
  if (!isPlainObject(value) || !Array.isArray(value['items'])) {
    throw new Error('Input must be an object with an items array.')
  }
  return {
    __proto__: null,
    items: value['items'].map(validateWorkItem),
    planningDocument: validatePlanningDocument(value['planningDocument']),
  } as StatusUpdateInput
}

export function renderStatusUpdate(
  input: StatusUpdateInput,
  format: 'markdown' | 'notion',
  options: RenderStatusUpdateOptions = {},
): string {
  const config = { __proto__: null, ...options }
  const layout = config.layout ?? 'standup'
  if (
    layout === 'planning' &&
    !/^user:\/\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(
      config.personUrl ?? '',
    )
  ) {
    throw new Error(
      'Planning output requires the active user’s resolved Notion user URL. Supply --person.',
    )
  }
  const renderItem = (item: StatusWorkItem): string => {
    const issue = item.issue
      ? format === 'markdown'
        ? `[${item.issue}](${issueUrl(item.issue)})`
        : `<a href="${issueUrl(item.issue)}">${item.issue}</a>`
      : undefined
    const pullRequests = (item.pullRequests ?? []).map(pullRequest =>
      format === 'markdown'
        ? `[PR #${pullRequest.number}](${pullRequestUrl(pullRequest)})`
        : `<a href="${pullRequestUrl(pullRequest)}">PR #${pullRequest.number}</a>`,
    )
    const summary = linkIssueReferences(
      format === 'markdown'
        ? escapeMarkdown(item.summary)
        : escapeHtml(item.summary),
      format,
    )
    const label = issue ?? pullRequests.shift() ?? 'Work item'
    const children = pullRequests.length
      ? format === 'markdown'
        ? `\n${pullRequests.map(reference => `  - ${reference}`).join('\n')}`
        : `<ul>${pullRequests.map(reference => `<li>${reference}</li>`).join('')}</ul>`
      : ''
    return format === 'markdown'
      ? `- ${label}: ${summary}${children}`
      : `<li>${label}: ${summary}${children}</li>`
  }
  const renderGroup = (
    title: string,
    items: StatusWorkItem[],
    headingLevel = 3,
  ): string => {
    const entries = items.map(renderItem)
    if (!entries.length) {
      return ''
    }
    if (format === 'markdown') {
      return [`${'#'.repeat(headingLevel)} ${title}`, ...entries].join('\n')
    }
    const listItems = entries.join('')
    return `<h${headingLevel}>${title}</h${headingLevel}><ul>${listItems}</ul>`
  }
  const renderSection = (
    title: string,
    groups: string[],
    itemsByStatus: Map<string, StatusWorkItem[]>,
  ): string => {
    const entries = groups.flatMap(group =>
      (itemsByStatus.get(group) ?? []).map(renderItem),
    )
    const mention = `<mention url="${config.personUrl}" />`
    return format === 'markdown'
      ? `## ${title}\n\n- ${mention}${
          entries.length
            ? '\n' +
              entries
                .join('\n')
                .split(/\r?\n/)
                .map(line => `  ${line}`)
                .join('\n')
            : ''
        }`
      : `<h2>${title}</h2><ul><li>${mention}${entries.length ? `<ul>${entries.join('')}</ul>` : ''}</li></ul>`
  }

  const itemsByStatus = new Map(
    STATUS_ORDER.map(status => [
      status,
      input.items.filter(item => item.status === status),
    ]),
  )
  const sections =
    layout === 'planning'
      ? [
          renderSection('Status', ['In Progress', 'In Review'], itemsByStatus),
          renderSection('Plan for the week', ['Todo'], itemsByStatus),
        ]
      : STATUS_ORDER.map(status =>
          renderGroup(status, itemsByStatus.get(status) ?? [], 2),
        )
  const output = sections
    .filter(Boolean)
    .join(format === 'markdown' ? '\n\n' : '')
  const planningDocument = input.planningDocument
  if (planningDocument === undefined || layout === 'planning') {
    return output
  }
  const title =
    format === 'markdown'
      ? escapeMarkdown(planningDocument.title)
      : escapeHtml(planningDocument.title)
  const planningSection =
    format === 'markdown'
      ? `## Planning\n- [${title}](${planningDocument.url})`
      : `<p><strong>Planning</strong></p><ul><li><a href="${escapeHtml(planningDocument.url)}">${title}</a></li></ul>`
  return `${output}\n\n${planningSection}`
}

function requiredPlanningArgument(
  argv: readonly string[],
  name: string,
): string {
  const index = argv.indexOf(name)
  const value = index < 0 ? undefined : argv[index + 1]
  if (!value || value.startsWith('--')) {
    throw new Error(
      `Missing ${name} for planning update-json. Supply the fetched page and resolved person identity.`,
    )
  }
  return value
}

function preparePlanningUpdate(
  input: StatusUpdateInput,
  argv: readonly string[],
) {
  const pagePath = requiredPlanningArgument(argv, '--page-snapshot')
  const pageId = requiredPlanningArgument(argv, '--page-id')
  const personUrl = requiredPlanningArgument(argv, '--person')
  const rendered = renderStatusUpdate(input, 'markdown', {
    layout: 'planning',
    personUrl,
  })
  const { 0: status, 1: plan } = rendered
    .replace(/^## Status\n*/u, '')
    .split('\n\n## Plan for the week\n')
  return buildPlanningPageUpdate({
    pageId,
    personUrl,
    snapshot: readFileSync(pagePath, 'utf8'),
    status: planningChildItems(status ?? ''),
    plan: planningChildItems(plan ?? ''),
  })
}

export function planningChildItems(section: string): string {
  return section
    .trim()
    .replace(/^- <mention[^\n]+\n?/u, '')
    .replace(/^  /gmu, '')
    .trim()
}

export function main(
  argv: readonly string[],
  layout: StatusUpdateLayout,
): ScriptResult {
  const formatIndex = argv.indexOf('--format')
  const formatValue = formatIndex >= 0 ? argv[formatIndex + 1] : 'markdown'
  if (
    formatValue !== 'markdown' &&
    formatValue !== 'notion' &&
    formatValue !== 'update-json'
  ) {
    throw new Error('--format must be markdown, notion, or update-json.')
  }
  const inputIndex = argv.indexOf('--input')
  const inputPath = inputIndex >= 0 ? argv[inputIndex + 1] : undefined
  if (!inputPath) {
    throw new Error('Pass --input <file.json> with status update data.')
  }
  const input = validateInput(JSON.parse(readFileSync(inputPath, 'utf8')))
  if (formatValue === 'update-json') {
    if (layout !== 'planning') {
      throw new Error(
        'update-json supports planning pages only. Use notion:planning:update for targeted edits.',
      )
    }
    const update = preparePlanningUpdate(input, argv)
    if (isJsonRequested(process.argv.slice(2))) {
      return { exitCode: 0, data: update }
    }
    logger.log(JSON.stringify(update))
    return { exitCode: 0 }
  }
  const personUrl =
    layout === 'planning'
      ? requiredPlanningArgument(argv, '--person')
      : undefined
  const output = renderStatusUpdate(input, formatValue, { layout, personUrl })
  if (isJsonRequested(process.argv.slice(2))) {
    return { exitCode: 0, data: { output } }
  }
  logger.log(output)
  return { exitCode: 0 }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'formats verified Linear work items and pull requests for Notion status documents',
  help: `Usage: pnpm run notion:<planning|standup>:update --input <file.json>
  [--format markdown|notion|update-json]

  --input   JSON file containing verified items and an optional planningDocument link
  --format  markdown emits linked Markdown; notion emits linked HTML for rich paste
  --page-snapshot  complete fetched page text for planning update-json
  --page-id       fetched destination page ID
  --person        required for planning: active user's resolved Notion user:// UUID
  --json    reserved for machine-readable command metadata`,
  json: 'result',
}

export function runStatusUpdate(layout: StatusUpdateLayout): void {
  runMain(() => main(getScriptArgs(), layout), SCRIPT_META)
}
