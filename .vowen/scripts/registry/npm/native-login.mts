import { openBrowseTask } from '../../browser/browse/task.mts'

import type { BrowseTask } from '../../browser/browse/task.mts'
import { npmWhoami } from './auth-identity.mts'
import {
  browseHandoffContinued,
  verifyNpmBrowseIdentity,
} from './npm-browse-identity.mts'

export const NPM_OTP_POLL_INTERVAL_MS = 500
export const NPM_OTP_POLL_TIMEOUT_MS = 600_000

export function nativeNpmGrantUrl(candidate: string): URL | undefined {
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return undefined
  }
  if (
    url.href !== candidate ||
    url.protocol !== 'https:' ||
    !['npmjs.com', 'www.npmjs.com'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  ) {
    return undefined
  }
  const cliGrant = /^\/auth\/cli\/[a-z0-9._-]+$/iu.test(url.pathname)
  const loginGrant =
    url.pathname === '/login' &&
    url.searchParams.size === 1 &&
    /^\/login\/cli\/[a-z0-9._-]+$/iu.test(url.searchParams.get('next') ?? '')
  if ((!cliGrant || url.search) && !loginGrant) {
    return undefined
  }
  url.hostname = 'www.npmjs.com'
  return url
}

export function buildSecurityKeyTriggerExpression(): string {
  return `() => {
    if (location.origin !== 'https://www.npmjs.com') {
      return { clickedSecurityKey: false };
    }
    const visible = el => el.getClientRects().length > 0 && !el.disabled;
    const buttons = [...document.querySelectorAll('button,a[role="button"],input[type="submit"],input[type="button"]')].filter(visible);
    const securityBtn = buttons.find(btn => {
      const text = (btn.innerText || btn.value || btn.getAttribute('aria-label') || '').trim();
      return /use\\s+(?:security\\s+key|passkey)|authenticate\\s+with\\s+security\\s+key/i.test(text);
    });
    if (securityBtn) {
      securityBtn.click();
      return { clickedSecurityKey: true };
    }
    return { clickedSecurityKey: false };
  }`
}

export async function prepareNpmSecurityKeyPrompt(
  task: BrowseTask,
): Promise<{ readonly clickedSecurityKey: boolean }> {
  const res = await task.call<Record<string, unknown>>('eval', {
    expression: buildSecurityKeyTriggerExpression(),
  })
  return {
    clickedSecurityKey: res['clickedSecurityKey'] === true,
  }
}

export async function openNativeNpmGrantUrl(
  url: string,
  options?:
    | {
        allowUnauthenticated?: boolean | undefined
        browserId?: string | undefined
        signal?: AbortSignal | undefined
        taskName?: string | undefined
      }
    | undefined,
): Promise<BrowseTask> {
  const opts = { __proto__: null, ...options }
  const expectedAccount = await npmWhoami()
  if (!expectedAccount && !opts.allowUnauthenticated) {
    throw new Error(
      'npm CLI identity is unavailable; refusing approval browser task.',
    )
  }
  const target = nativeNpmGrantUrl(url)
  if (!target) {
    throw new Error(
      'Cannot open npm approval. Where: npm grant URL. Saw: an untrusted URL; wanted an exact HTTPS npmjs.com CLI grant. Fix: restart the npm command.',
    )
  }
  const task = await openBrowseTask({
    allowedOrigins: ['https://www.npmjs.com'],
    ...(opts.browserId ? { browserId: opts.browserId } : {}),
    group: 'npm-staged-approval',
    keepVisible: true,
    targetUrl: target.href,
    timeoutMs: NPM_OTP_POLL_TIMEOUT_MS,
  })
  try {
    const handoff = await task.handoff(
      `Complete the npm approval for ${opts.taskName ?? 'the staged publish'} in Chrome, including any OTP. The code is entered and submitted by you; Vowen does not read it.`,
      NPM_OTP_POLL_TIMEOUT_MS,
      opts.signal,
    )
    if (!browseHandoffContinued(handoff)) {
      throw new Error('npm approval handoff did not continue.')
    }
    if (expectedAccount) {
      await verifyNpmBrowseIdentity(task, expectedAccount)
    }
  } catch (error) {
    await task.close().catch(() => undefined)
    throw error
  }
  return task
}

export function redactNativeNpmGrantOutput(text: string): string {
  return text.replace(
    // Redact npm auth/login grants and the registry completion authId.
    /https?:\/\/(?:[a-z0-9.-]*npmjs\.com\/(?:auth|login)(?:\/cli\/[^\s?#]+)?[^\s]*|registry\.npmjs\.org\/-\/v1\/done\?authId=[^\s]+)/giu,
    '[redacted npm authentication grant]',
  )
}
