#!/usr/bin/env node
/**
 * @file Enforce `tfa_enforced: true` (Require two-factor authentication for
 *   all organization members) on one or more npm organizations. Dry-run by
 *   default; `--apply` mutates the registry via the attended Browse session.
 */

import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  browseHandoffContinued,
  withBrowseTask,
} from '../../../browser/browse/task.mts'
import type { BrowseTask } from '../../../browser/browse/task.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import { getScriptArgs } from '../../../process/script-output.mts'
import {
  isNpmEscalationContext,
  readOrgTfaPosture,
} from '../web-context.mts'

const NPM_ORIGIN = 'https://www.npmjs.com'
const HANDOFF_TIMEOUT_MS = 10 * 60 * 1000
const ORG_NAME_RE = /^[a-z0-9][a-z0-9-]{0,38}$/iu

export interface OrgTfaEnforceResult {
  readonly org: string
  readonly status: 'planned' | 'conforms' | 'applied' | 'failed'
  readonly tfaEnforced?: boolean | undefined
  readonly tfaDisabledCount?: number | undefined
  readonly detail?: string | undefined
}

export function normalizeOrgName(raw: string): string {
  const org = raw.trim().replace(/^@/, '')
  if (!ORG_NAME_RE.test(org)) {
    throw new TypeError(`Invalid npm organization name: ${raw}`)
  }
  return org
}

export function buildOrgMembersContextFetchExpression(org: string): string {
  const pathStr = JSON.stringify(`/settings/${encodeURIComponent(org)}/members`)
  return `async () => {
    if (location.origin !== 'https://www.npmjs.com') {
      return { state: 'wrong-page', href: location.href };
    }
    const bodyText = document.body?.innerText || '';
    const visible = el => el.getClientRects().length > 0;
    const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.form && visible(input));
    const escalateForm = document.querySelector('form[action="/escalate"]');
    const webauthnBtn = [...document.querySelectorAll('button')].some(b => visible(b) && /use security key|use passkey|authenticate with security key|confirm your identity/i.test(b.textContent || ''));
    if (location.pathname.startsWith('/escalate') || Boolean(escalateForm) || webauthnBtn || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(bodyText)) {
      return { state: 'challenge', href: location.href };
    }
    const res = await fetch(${pathStr}, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'x-spiferack': '1' },
    });
    if (res.url && res.url.includes('/escalate')) {
      return { state: 'challenge', status: res.status, href: res.url };
    }
    const text = await res.text();
    try {
      const data = JSON.parse(text);
      const ctx = data && typeof data === 'object' && 'context' in data ? data.context : data;
      return {
        state: 'ok',
        status: res.status,
        href: location.href,
        notifications: Array.isArray(ctx?.notifications) ? ctx.notifications : undefined,
        context: ctx,
      };
    } catch {
      if (/\\/escalate|escalateType|publicKeyCredentialRequestOptions|one-time password|use security key|verify you are human|cloudflare/i.test(text)) {
        return { state: 'challenge', status: res.status, href: res.url || location.href };
      }
      return {
        state: 'invalid-context',
        status: res.status,
        resUrl: res.url,
        href: location.href,
        textSnippet: text.slice(0, 200),
        bodySnippet: bodyText.slice(0, 250),
      };
    }
  }`
}

export async function readOrgMembersViaTask(
  task: BrowseTask,
  org: string,
): Promise<{
  state: 'ok' | 'challenge' | 'error'
  context?: unknown
  detail?: string
  href?: string | undefined
  notifications?: unknown[] | undefined
}> {
  let res: Record<string, unknown>
  try {
    res = await task.call<Record<string, unknown>>('eval', {
      expression: buildOrgMembersContextFetchExpression(org),
    })
  } catch (err) {
    return {
      state: 'error',
      detail: err instanceof Error ? err.message : String(err),
    }
  }
  const href = typeof res['href'] === 'string' ? res['href'] : undefined
  const notifications = Array.isArray(res['notifications'])
    ? (res['notifications'] as unknown[])
    : undefined
  if (res['state'] === 'challenge' || isNpmEscalationContext(res['context'])) {
    return { state: 'challenge', context: res['context'], href, notifications }
  }
  if (res['state'] !== 'ok') {
    const parts = [
      String(res['state']),
      res['status'] !== undefined ? `status=${String(res['status'])}` : '',
      typeof res['resUrl'] === 'string' ? `resUrl=${res['resUrl']}` : '',
      typeof res['textSnippet'] === 'string'
        ? `text=${JSON.stringify(res['textSnippet'])}`
        : '',
      typeof res['bodySnippet'] === 'string'
        ? `body=${JSON.stringify(res['bodySnippet'])}`
        : '',
    ].filter(Boolean)
    return { state: 'error', detail: parts.join(' '), href }
  }
  return { state: 'ok', context: res['context'], href, notifications }
}

export async function submitOrgTfaEnableForm(
  task: BrowseTask,
  org: string,
  allowRemoveMembers: boolean,
): Promise<{
  submitClick: Record<string, unknown>
  verifyRead: Awaited<ReturnType<typeof readOrgMembersViaTask>>
}> {
  await task.navigate(
    `${NPM_ORIGIN}/org/${encodeURIComponent(org)}/tfa-enforced-enable`,
  )
  const pageState = await task.call<Record<string, unknown>>('eval', {
    expression: `() => {
      const bodyText = document.body?.innerText || '';
      const visible = el => el.getClientRects().length > 0;
      const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.form && visible(input));
      const escalateForm = document.querySelector('form[action="/escalate"]');
      const webauthnBtn = [...document.querySelectorAll('button')].some(b => visible(b) && /use security key|use passkey|authenticate with security key|confirm your identity/i.test(b.textContent || ''));
      if (location.pathname.startsWith('/escalate') || Boolean(escalateForm) || webauthnBtn || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(bodyText)) {
        return { state: 'challenge', href: location.href };
      }
      const input = document.querySelector('#tfa-enforced-enable_orgname');
      if (!input) {
        return { state: 'form-missing', href: location.href, bodySnippet: bodyText.slice(0, 250) };
      }
      return {
        state: 'ready',
        href: location.href,
        noUsersRemoved: /no users will be removed/i.test(bodyText),
      };
    }`,
  })
  if (pageState['state'] === 'challenge') {
    return {
      submitClick: {},
      verifyRead: {
        state: 'challenge',
        href: String(pageState['href'] ?? ''),
      },
    }
  }
  if (pageState['state'] !== 'ready') {
    return {
      submitClick: {},
      verifyRead: {
        state: 'error',
        detail: `${String(pageState['state'])} ${String(pageState['bodySnippet'] ?? '')}`.trim(),
        href: String(pageState['href'] ?? ''),
      },
    }
  }
  if (!allowRemoveMembers && pageState['noUsersRemoved'] !== true) {
    return {
      submitClick: {},
      verifyRead: {
        state: 'error',
        detail:
          'Enabling org 2FA would remove members without 2FA; re-run with --allow-remove-members after confirming.',
        href: String(pageState['href'] ?? ''),
      },
    }
  }
  await task.call('fill', {
    selector: '#tfa-enforced-enable_orgname',
    value: org,
  })
  await sleep(250)
  const submitClick = await task.call<Record<string, unknown>>('click', {
    selector: '#tfa-enforced-enable button[type="submit"]',
  })
  if (
    Boolean(submitClick['challenge']) ||
    (typeof submitClick['url'] === 'string' &&
      submitClick['url'].includes('/escalate'))
  ) {
    return {
      submitClick,
      verifyRead: {
        state: 'challenge',
        href: String(submitClick['url'] ?? ''),
      },
    }
  }
  let verifyRead: Awaited<ReturnType<typeof readOrgMembersViaTask>> = {
    state: 'error',
    detail: 'not-polled',
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await sleep(500)
    // eslint-disable-next-line no-await-in-loop
    verifyRead = await readOrgMembersViaTask(task, org)
    if (
      verifyRead.state === 'challenge' ||
      (verifyRead.state === 'ok' &&
        readOrgTfaPosture(verifyRead.context).compliant)
    ) {
      break
    }
  }
  return { submitClick, verifyRead }
}

export async function enforceOrgTfaViaWebContext(
  rawOrgs: readonly string[],
  apply: boolean,
  allowRemoveMembers = false,
): Promise<OrgTfaEnforceResult[]> {
  const orgs = rawOrgs.map(normalizeOrgName)
  const results: OrgTfaEnforceResult[] = []
  const firstOrg = orgs[0]
  if (!firstOrg) {
    return results
  }
  await withBrowseTask(
    {
      allowedOrigins: [NPM_ORIGIN],
      group: 'npm-org-tfa-enforce',
      keepVisible: true,
      targetUrl: `${NPM_ORIGIN}/settings/${encodeURIComponent(firstOrg)}/members`,
    },
    async task => {
      for (let i = 0; i < orgs.length; i += 1) {
        const org = orgs[i]!
        // eslint-disable-next-line no-await-in-loop
        let read = await readOrgMembersViaTask(task, org)
        if (read.state === 'challenge') {
          // eslint-disable-next-line no-await-in-loop
          await task.navigate(
            `${NPM_ORIGIN}/settings/${encodeURIComponent(org)}/members`,
          )
          // eslint-disable-next-line no-await-in-loop
          const handoff = await task.handoff(
            `Complete npm verification for org ${org} in Chrome to check 2FA enforcement.`,
            HANDOFF_TIMEOUT_MS,
          )
          if (!browseHandoffContinued(handoff)) {
            results.push({
              org,
              status: 'failed',
              detail: 'npm verification handoff did not continue',
            })
            continue
          }
          // eslint-disable-next-line no-await-in-loop
          read = await readOrgMembersViaTask(task, org)
        }
        if (read.state !== 'ok') {
          results.push({
            org,
            status: 'failed',
            detail: read.detail ?? read.state,
          })
          continue
        }
        const posture = readOrgTfaPosture(read.context)
        if (posture.compliant) {
          results.push({
            org,
            status: 'conforms',
            tfaEnforced: posture.tfaEnforced,
            tfaDisabledCount: posture.tfaDisabledCount,
          })
          continue
        }
        if (!allowRemoveMembers && (posture.tfaDisabledCount ?? 0) > 0) {
          results.push({
            org,
            status: 'failed',
            tfaEnforced: posture.tfaEnforced,
            tfaDisabledCount: posture.tfaDisabledCount,
            detail: `${posture.tfaDisabledCount} member(s) lack 2FA; re-run with --allow-remove-members after confirming.`,
          })
          continue
        }
        if (!apply) {
          results.push({
            org,
            status: 'planned',
            tfaEnforced: posture.tfaEnforced,
            tfaDisabledCount: posture.tfaDisabledCount,
          })
          continue
        }
        // eslint-disable-next-line no-await-in-loop
        let { submitClick, verifyRead } = await submitOrgTfaEnableForm(
          task,
          org,
          allowRemoveMembers,
        )
        if (verifyRead.state === 'challenge') {
          // eslint-disable-next-line no-await-in-loop
          const handoff = await task.handoff(
            `Complete npm verification for org ${org} in Chrome (check "Don't ask again for 5 minutes" if shown) to enforce 2FA.`,
            HANDOFF_TIMEOUT_MS,
          )
          if (browseHandoffContinued(handoff)) {
            let okNonCompliantCount = 0
            for (let attempt = 0; attempt < 8; attempt += 1) {
              // eslint-disable-next-line no-await-in-loop
              await sleep(500)
              // eslint-disable-next-line no-await-in-loop
              verifyRead = await readOrgMembersViaTask(task, org)
              if (verifyRead.state === 'ok') {
                if (readOrgTfaPosture(verifyRead.context).compliant) {
                  break
                }
                okNonCompliantCount += 1
                if (okNonCompliantCount >= 3) {
                  break
                }
              }
            }
            if (
              verifyRead.state === 'ok' &&
              !readOrgTfaPosture(verifyRead.context).compliant
            ) {
              // eslint-disable-next-line no-await-in-loop
              ;({ submitClick, verifyRead } = await submitOrgTfaEnableForm(
                task,
                org,
                allowRemoveMembers,
              ))
            }
          }
        }
        const verifyPosture = readOrgTfaPosture(verifyRead.context)
        if (verifyRead.state === 'ok' && verifyPosture.compliant) {
          results.push({
            org,
            status: 'applied',
            tfaEnforced: verifyPosture.tfaEnforced,
            tfaDisabledCount: verifyPosture.tfaDisabledCount,
          })
        } else {
          results.push({
            org,
            status: 'failed',
            tfaEnforced: verifyPosture.tfaEnforced,
            tfaDisabledCount: verifyPosture.tfaDisabledCount,
            detail: `verify=${verifyRead.state}; tfaEnforced=${String(verifyPosture.tfaEnforced)}; detail=${String(verifyRead.detail ?? '')}; href=${String(verifyRead.href ?? '')}; clickUrl=${String(submitClick['url'] ?? '')}; notifications=${JSON.stringify(verifyRead.notifications ?? [])}`,
          })
        }
        if (i < orgs.length - 1) {
          // eslint-disable-next-line no-await-in-loop
          await sleep(300)
        }
      }
    },
  )
  return results
}

export async function main(): Promise<number> {
  const args = getScriptArgs()
  const apply = args.includes('--apply')
  const allowRemoveMembers = args.includes('--allow-remove-members')
  const json = args.includes('--json')
  const orgs = args.filter(a => !a.startsWith('-'))
  if (orgs.length === 0) {
    console.error(
      'Usage: node org-tfa-enforce.mts <org...> [--apply] [--allow-remove-members] [--json]',
    )
    return 1
  }
  const results = await enforceOrgTfaViaWebContext(
    orgs,
    apply,
    allowRemoveMembers,
  )
  const failed = results.filter(r => r.status === 'failed').length
  if (json) {
    console.log(JSON.stringify({ ok: failed === 0, results }, null, 2))
  } else {
    for (let i = 0; i < results.length; i += 1) {
      const r = results[i]!
      console.log(`${r.org}: ${r.status}${r.detail ? ` (${r.detail})` : ''}`)
    }
  }
  return failed === 0 ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Enforce tfa_enforced=true (Require two-factor authentication) on npm organizations',
  help: 'Usage: node org-tfa-enforce.mts <org...> [--apply] [--allow-remove-members] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  void runMain(main, SCRIPT_META)
}
