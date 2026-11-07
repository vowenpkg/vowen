import { startBrowserTask } from '../../ai/browser/bridge.mts'

import type { BrowserTask } from '../../ai/browser/bridge.mts'

export const NPM_OTP_POLL_INTERVAL_MS = 500
export const NPM_OTP_POLL_TIMEOUT_MS = 600_000

function nativeNpmGrantUrl(candidate: string): URL | undefined {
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

export async function openNativeNpmGrantUrl(
  url: string,
  options?: { taskName?: string | undefined } | undefined,
): Promise<BrowserTask> {
  const opts = { __proto__: null, ...options }
  const target = nativeNpmGrantUrl(url)
  if (!target) {
    throw new Error(
      'Cannot open npm approval. Where: npm grant URL. Saw: an untrusted URL; wanted an exact HTTPS npmjs.com CLI grant. Fix: restart the npm command.',
    )
  }
  const task = await startBrowserTask({
    authCommand: 'npm:auth login',
    targetUrl: target.href,
    taskName: opts.taskName ?? 'npm-approval',
  })
  const authInput = { account: '', org: '' }
  let otpDeadline: number | undefined
  let challengeCount = 0
  let result = await task.action('npm.advance-auth', authInput)
  for (; result['challenge'];) {
    if (result['challenge'] === 'otp') {
      otpDeadline ??= Date.now() + NPM_OTP_POLL_TIMEOUT_MS
      if (Date.now() >= otpDeadline) {
        await task.cleanup()
        throw new Error('npm approval OTP timed out. Retry the npm command.')
      }
      const pollDelay = Math.min(
        NPM_OTP_POLL_INTERVAL_MS,
        Math.max(0, otpDeadline - Date.now()),
      )
      await new Promise(resolve => setTimeout(resolve, pollDelay))
      result = await task.action('npm.advance-auth', authInput)
      continue
    }
    otpDeadline = undefined
    if (challengeCount >= 3) {
      await task.cleanup()
      throw new Error(
        'npm approval challenge persisted after three attended episodes. Complete the displayed grant and retry the npm command.',
      )
    }
    const help = await task.help(
      `Complete the npm ${String(result['challenge'])} challenge in the owned Chrome AI Actions Log window. OTP remains focused and is never read by automation.`,
    )
    if (help.outcome !== 'completed') {
      await task.cleanup()
      throw new Error(`npm approval challenge ${help.outcome}`)
    }
    challengeCount += 1
    result = await task.action('npm.advance-auth', authInput)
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
