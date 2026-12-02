/**
 * @file Markdown rendering helpers for Node.js security release reminder
 *   issues, PR descriptions, and permission-fallback notices.
 */

import { NODE_PIN_STATES } from './state.mts'

import type { NodeSecurityReport, UpcomingReminder } from './state.mts'

export const REMINDER_MARKER_PREFIX = '<!-- vowen-node-security-reminder:'
export const POLLING_MARKER_PREFIX = '<!-- vowen-node-security-polling:'
export const PR_MARKER = '<!-- vowen-node-security-pr -->'
export const PR_LINKED_MARKER_PREFIX = '<!-- vowen-node-security-pr-linked:'
export const FALLBACK_MARKER = '<!-- vowen-node-security-fallback -->'

export function renderReminderIssue(
  reminder: UpcomingReminder,
  _report: NodeSecurityReport,
): { readonly title: string; readonly body: string; readonly marker: string } {
  const marker = `${REMINDER_MARKER_PREFIX}${reminder.advisory.slug} -->`
  const majors = reminder.affectedRepoMajors.map(m => `${m}.x`).join(', ')
  const title = `Node.js security release reminder (${reminder.releaseDate}): ${majors}`
  const body = [
    marker,
    `## Upcoming Node.js Security Release (${reminder.releaseDate})`,
    '',
    `- **Advisory:** [${reminder.advisory.title}](${reminder.advisory.link})`,
    `- **Affected majors in this repo:** ${majors}`,
    `- **Days until release:** ${reminder.daysUntil}`,
    `- **Polling schedule:** \`${reminder.recommendedCron}\` (checks every 2 hours on release day and opens a PR automatically once patches land).`,
  ].join('\n')
  return { title, body, marker }
}

export function renderSecurityPr(
  report: NodeSecurityReport,
  changedFiles: readonly string[],
  reminderIssueNumber?: number,
): { readonly title: string; readonly body: string } {
  const updates = report.evaluations.filter(
    e => e.state === NODE_PIN_STATES.UPDATE_AVAILABLE && e.targetVersion,
  )
  const summaryLines = updates.map(
    e =>
      `- \`${e.pin.file}:${e.pin.line}\`: \`${e.pin.rawValue}\` -> \`${e.targetVersion}\` (${e.reason})`,
  )
  const title = 'chore(ci): update Node.js pins for security release'
  const body = [
    PR_MARKER,
    '## Node.js Security Release Updates',
    '',
    ...summaryLines,
    '',
    `Updated files: ${changedFiles.map(f => `\`${f}\``).join(', ')}`,
    ...(reminderIssueNumber ? ['', `Closes #${reminderIssueNumber}`] : []),
  ].join('\n')
  return { title, body }
}

export function renderFallbackIssue(changedFiles: readonly string[]): {
  readonly title: string
  readonly body: string
} {
  return {
    title: 'Node.js security release available (workflows permission needed)',
    body: [
      FALLBACK_MARKER,
      '## Node.js Security Release Available (Manual Apply Required)',
      '',
      'The bot token lacks `workflows` permission to push `.github/workflows/*` changes.',
      'Run `node scripts/update/node/security/apply.mts` locally (or configure `VOWEN_WORKFLOW_BOT_TOKEN` / `VOWEN_PR_CLIENT_ID`).',
      '',
      `Files needing update: ${changedFiles.map(f => `\`${f}\``).join(', ')}`,
    ].join('\n'),
  }
}
