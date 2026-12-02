#!/usr/bin/env node
/**
 * @file Enforce `mfa=publish` (`tfa-always-required` — "Require two-factor
 *   authentication and disallow bypass 2fa tokens (recommended)") on one or
 *   more npm packages. Dry-run by default; `--apply` mutates the registry.
 *   Uses a single attended Browse session (`x-spiferack: 1`) by default so
 *   batches reuse the escalated session and verify each write on re-read.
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
import { createStateMachine } from '../../../state-machine.mts'
import { enforceMfaPublish } from '../placeholder.mts'
import {
  isNpmEscalationContext,
  readPublishingAccessPosture,
  REQUIRED_PUBLISHING_ACCESS,
} from '../web-context.mts'

const NPM_ORIGIN = 'https://www.npmjs.com'
const HANDOFF_TIMEOUT_MS = 10 * 60 * 1000
const PACE_MS = 2500
const RATE_LIMIT_BASE_MS = 15_000
const MAX_RATE_LIMIT_RETRIES = 4

export function parseRetryAfterMs(raw: unknown, attempt: number): number {
  const sec = typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN
  if (Number.isFinite(sec) && sec > 0) {
    return Math.max(sec * 1000, RATE_LIMIT_BASE_MS)
  }
  return Math.min(60_000, RATE_LIMIT_BASE_MS * (attempt + 1))
}

export interface MfaEnforceResult {
  readonly pkg: string
  readonly status: 'planned' | 'conforms' | 'applied' | 'failed'
  readonly publishingAccess?: string | undefined
  readonly exitCode?: number | undefined
  readonly detail?: string | undefined
}

export function buildAccessContextFetchExpression(pkg: string): string {
  const pathStr = JSON.stringify(`/package/${encodeURIComponent(pkg)}/access`)
  return `async () => {
    if (location.origin !== 'https://www.npmjs.com') {
      return { state: 'wrong-page', href: location.href };
    }
    const bodyText = document.body?.innerText || '';
    if (/too many requests|rate limit/i.test(bodyText)) {
      return { state: 'rate-limited', status: 429, href: location.href };
    }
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
    if (res.status === 429) {
      return { state: 'rate-limited', status: 429, retryAfter: res.headers.get('retry-after'), href: location.href };
    }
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

export async function readPackageAccessViaTask(
  task: BrowseTask,
  pkg: string,
): Promise<{
  state: 'ok' | 'challenge' | 'error'
  context?: unknown
  detail?: string
  href?: string | undefined
  notifications?: unknown[] | undefined
}> {
  let res: Record<string, unknown> = {}
  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await task.call<Record<string, unknown>>('eval', {
        expression: buildAccessContextFetchExpression(pkg),
      })
    } catch (err) {
      return {
        state: 'error',
        detail: err instanceof Error ? err.message : String(err),
      }
    }
    if (res['state'] === 'rate-limited' && attempt < MAX_RATE_LIMIT_RETRIES) {
      const waitMs = parseRetryAfterMs(res['retryAfter'], attempt)
      process.stderr.write(
        `[mfa-enforce] 429 rate-limited on ${pkg}; cooling off ${Math.ceil(waitMs / 1000)}s...\n`,
      )
      // eslint-disable-next-line no-await-in-loop
      await sleep(waitMs)
      continue
    }
    break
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

export async function submitPublishingAccessForm(
  task: BrowseTask,
  pkg: string,
): Promise<{
  submitClick: Record<string, unknown>
  verifyRead: Awaited<ReturnType<typeof readPackageAccessViaTask>>
}> {
  await task.navigate(`${NPM_ORIGIN}/package/${encodeURIComponent(pkg)}/access`)
  let formReady = false
  let lastPageState: Record<string, unknown> = {}
  let rateLimitNavs = 0
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      lastPageState = await task.call<Record<string, unknown>>('eval', {
        expression: `() => {
          const bodyText = document.body?.innerText || '';
          if (/too many requests|rate limit/i.test(bodyText)) {
            return { state: 'rate-limited', href: location.href };
          }
          const visible = el => el.getClientRects().length > 0;
          const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.form && visible(input));
          const escalateForm = document.querySelector('form[action="/escalate"]');
          const webauthnBtn = [...document.querySelectorAll('button')].some(b => visible(b) && /use security key|use passkey|authenticate with security key|confirm your identity/i.test(b.textContent || ''));
          if (location.pathname.startsWith('/escalate') || Boolean(escalateForm) || webauthnBtn || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(bodyText)) {
            return { state: 'challenge', href: location.href };
          }
          const radio = document.querySelector('#package-settings_publishingAccess_${REQUIRED_PUBLISHING_ACCESS}');
          const btn = document.querySelector('#package-settings button[type="submit"]');
          if (radio && btn) {
            return { state: 'ready', href: location.href };
          }
          return { state: 'waiting', href: location.href, bodySnippet: bodyText.slice(0, 200) };
        }`,
      })
    } catch {
      lastPageState = { state: 'waiting' }
    }
    if (lastPageState['state'] === 'rate-limited' && rateLimitNavs < 2) {
      rateLimitNavs += 1
      process.stderr.write(
        `[mfa-enforce] 429 page on ${pkg}; cooling off 20s...\n`,
      )
      // eslint-disable-next-line no-await-in-loop
      await sleep(20_000)
      // eslint-disable-next-line no-await-in-loop
      await task.navigate(
        `${NPM_ORIGIN}/package/${encodeURIComponent(pkg)}/access`,
      )
      continue
    }
    if (lastPageState['state'] === 'challenge') {
      return {
        submitClick: {},
        verifyRead: {
          state: 'challenge',
          href: String(lastPageState['href'] ?? ''),
        },
      }
    }
    if (lastPageState['state'] === 'ready') {
      formReady = true
      break
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(500)
  }
  if (!formReady) {
    const href = String(lastPageState['href'] ?? '')
    const bodySnippet = String(lastPageState['bodySnippet'] ?? '')
    return {
      submitClick: {},
      verifyRead: {
        state: 'error',
        detail: `form-missing href=${href} body=${JSON.stringify(bodySnippet)}`,
        href,
      },
    }
  }
  let submitClick: Record<string, unknown>
  try {
    await task.call('click', {
      selector: `#package-settings_publishingAccess_${REQUIRED_PUBLISHING_ACCESS}`,
    })
    await sleep(250)
    submitClick = await task.call<Record<string, unknown>>('click', {
      selector: '#package-settings button[type="submit"]',
    })
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    const fallbackRead = await readPackageAccessViaTask(task, pkg)
    return {
      submitClick: {},
      verifyRead:
        fallbackRead.state === 'ok'
          ? {
              state: 'error',
              detail: `click-failed: ${errMsg}`,
              href: fallbackRead.href,
            }
          : fallbackRead,
    }
  }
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
  let verifyRead: Awaited<ReturnType<typeof readPackageAccessViaTask>> = {
    state: 'error',
    detail: 'not-polled',
  }
  for (let attempt = 0; attempt < 4; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await sleep(2000)
    // eslint-disable-next-line no-await-in-loop
    verifyRead = await readPackageAccessViaTask(task, pkg)
    if (
      verifyRead.state === 'challenge' ||
      (verifyRead.state === 'ok' &&
        readPublishingAccessPosture(verifyRead.context).compliant)
    ) {
      break
    }
  }
  return { submitClick, verifyRead }
}

export async function enforceMfaViaWebContext(
  packages: readonly string[],
  apply: boolean,
): Promise<MfaEnforceResult[]> {
  const results: MfaEnforceResult[] = []
  const firstPkg = packages[0]
  if (!firstPkg) {
    return results
  }
  await withBrowseTask(
    {
      allowedOrigins: [NPM_ORIGIN],
      group: 'npm-mfa-enforce',
      keepVisible: true,
      targetUrl: `${NPM_ORIGIN}/package/${encodeURIComponent(firstPkg)}/access`,
    },
    async task => {
      const pushResult = (entry: MfaEnforceResult) => {
        results.push(entry)
        process.stderr.write(
          `[${results.length}/${packages.length}] ${entry.pkg}: ${entry.status}\n`,
        )
      }
      for (let i = 0; i < packages.length; i += 1) {
        if (i > 0) {
          // eslint-disable-next-line no-await-in-loop
          await sleep(PACE_MS)
        }
        const pkg = packages[i]!
        // eslint-disable-next-line no-await-in-loop
        let read = await readPackageAccessViaTask(task, pkg)
        if (read.state === 'challenge') {
          // eslint-disable-next-line no-await-in-loop
          await task.navigate(
            `${NPM_ORIGIN}/package/${encodeURIComponent(pkg)}/access`,
          )
          // eslint-disable-next-line no-await-in-loop
          const handoff = await task.handoff(
            `Complete npm verification for ${pkg} in Chrome to enforce ${REQUIRED_PUBLISHING_ACCESS}.`,
            HANDOFF_TIMEOUT_MS,
          )
          if (!browseHandoffContinued(handoff)) {
            pushResult({ pkg, status: 'failed', detail: 'npm verification handoff did not continue' })
            continue
          }
          // eslint-disable-next-line no-await-in-loop
          read = await readPackageAccessViaTask(task, pkg)
        }
        if (read.state !== 'ok') {
          pushResult({ pkg, status: 'failed', detail: read.detail ?? read.state })
          continue
        }
        const posture = readPublishingAccessPosture(read.context)
        if (posture.compliant) {
          pushResult({ pkg, status: 'conforms', publishingAccess: posture.publishingAccess })
          continue
        }
        if (!apply) {
          pushResult({ pkg, status: 'planned', publishingAccess: posture.publishingAccess })
          continue
        }
        // eslint-disable-next-line no-await-in-loop
        let { submitClick, verifyRead } = await submitPublishingAccessForm(
          task,
          pkg,
        )
        if (verifyRead.state === 'challenge') {
          // eslint-disable-next-line no-await-in-loop
          const handoff = await task.handoff(
            `Complete npm verification for ${pkg} in Chrome (check "Don't ask again for 5 minutes" if shown) to save ${REQUIRED_PUBLISHING_ACCESS}.`,
            HANDOFF_TIMEOUT_MS,
          )
          if (browseHandoffContinued(handoff)) {
            let okNonCompliantCount = 0
            for (let attempt = 0; attempt < 8; attempt += 1) {
              // eslint-disable-next-line no-await-in-loop
              await sleep(500)
              // eslint-disable-next-line no-await-in-loop
              verifyRead = await readPackageAccessViaTask(task, pkg)
              if (verifyRead.state === 'ok') {
                if (readPublishingAccessPosture(verifyRead.context).compliant) {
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
              !readPublishingAccessPosture(verifyRead.context).compliant
            ) {
              // eslint-disable-next-line no-await-in-loop
              ;({ submitClick, verifyRead } = await submitPublishingAccessForm(
                task,
                pkg,
              ))
            }
          }
        }
        const verifyPosture = readPublishingAccessPosture(verifyRead.context)
        if (verifyRead.state === 'ok' && verifyPosture.compliant) {
          pushResult({ pkg, status: 'applied', publishingAccess: verifyPosture.publishingAccess })
        } else {
          pushResult({
            pkg,
            status: 'failed',
            publishingAccess: verifyPosture.publishingAccess,
            detail: `verify=${verifyRead.state}; publishingAccess=${String(verifyPosture.publishingAccess)}; detail=${String(verifyRead.detail ?? '')}; href=${String(verifyRead.href ?? '')}; clickUrl=${String(submitClick['url'] ?? '')}; notifications=${JSON.stringify(verifyRead.notifications ?? [])}`,
          })
        }
      }
    },
  )
  return results
}

export async function runMfaEnforce(
  packages: readonly string[],
  apply: boolean,
  mode: 'web' | 'cli' = 'web',
): Promise<MfaEnforceResult[]> {
  if (mode === 'web') {
    return await enforceMfaViaWebContext(packages, apply)
  }
  const results: MfaEnforceResult[] = []
  const authWindow = createStateMachine<'closed' | 'open'>('closed', {
    closed: ['open'],
    open: ['open'],
  })
  for (let i = 0; i < packages.length; i += 1) {
    const pkg = packages[i]!
    if (!apply) {
      results.push({ pkg, status: 'planned' })
      continue
    }
    // eslint-disable-next-line no-await-in-loop
    const code = await enforceMfaPublish(pkg, authWindow.current() === 'open')
    if (code === 0) {
      authWindow.transition('open')
      results.push({ pkg, status: 'applied', exitCode: 0 })
    } else {
      results.push({ pkg, status: 'failed', exitCode: code })
    }
  }
  return results
}

export async function main(): Promise<number> {
  const args = getScriptArgs()
  const apply = args.includes('--apply')
  const json = args.includes('--json')
  const mode: 'web' | 'cli' = args.includes('--cli') ? 'cli' : 'web'
  const packages = args.filter(a => !a.startsWith('-'))
  if (packages.length === 0) {
    console.error(
      'Usage: node mfa-enforce.mts <pkg...> [--apply] [--cli|--web] [--json]',
    )
    return 1
  }
  const results = await runMfaEnforce(packages, apply, mode)
  const failed = results.filter(r => r.status === 'failed').length
  if (json) {
    console.log(JSON.stringify({ ok: failed === 0, results }, null, 2))
  } else {
    for (let i = 0; i < results.length; i += 1) {
      const r = results[i]!
      console.log(`${r.pkg}: ${r.status}${r.detail ? ` (${r.detail})` : ''}`)
    }
  }
  return failed === 0 ? 0 : 1
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Enforce mfa=publish (tfa-always-required) on npm packages to disallow bypass-2FA tokens',
  help: 'Usage: node mfa-enforce.mts <pkg...> [--apply] [--cli|--web] [--json]',
  json: 'native',
}

/* c8 ignore next -- importing a CLI module must not launch the command */
if (isMainModule(import.meta.url)) {
  void runMain(main, SCRIPT_META)
}
