import { browseHandoffContinued } from '../../browser/browse/task.mts'
import type { BrowseTask } from '../../browser/browse/task.mts'

export { browseHandoffContinued }

/**
 * Verify the signed-in npm identity on the Browse-owned page.
 */
export async function verifyNpmBrowseIdentity(
  task: BrowseTask,
  expectedAccount: string,
  options?: { readonly allowHandoff?: boolean | undefined } | undefined,
): Promise<void> {
  if (!/^[a-z0-9][a-z0-9._-]{0,213}$/iu.test(expectedAccount)) {
    throw new Error('Expected npm account is missing or invalid.')
  }
  const alreadyHandedOff =
    (typeof task.handoffCount === 'function' && task.handoffCount() > 0) ||
    (typeof task.state === 'function' && task.state() === 'handoff-completed')
  const challenge = await task.call<Record<string, unknown>>('eval', {
    expression: `() => {
      const body = document.body?.innerText || '';
      const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.getClientRects().length > 0);
      return { state: location.pathname.startsWith('/escalate') || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(body) ? 'challenge' : 'clear' };
    }`,
  })
  if (
    challenge['state'] === 'challenge' &&
    !alreadyHandedOff &&
    options?.allowHandoff !== false
  ) {
    const result = await task.handoff(
      'Complete npm human verification in Chrome, including any OTP. Vowen does not read or submit OTP codes.',
    )
    if (!browseHandoffContinued(result)) {
      throw new Error('npm browser verification handoff did not complete.')
    }
  }
  const quotedAccount = JSON.stringify(expectedAccount)
  const result = await task.call<Record<string, unknown>>('eval', {
    expression: `async () => {
      const expected = ${quotedAccount};
      if (location.origin !== 'https://www.npmjs.com') return { state: 'wrong-origin' };
      const ctxUser = window.__context__?.context?.user?.name || window.__context__?.user?.name;
      if (typeof ctxUser === 'string' && ctxUser.length > 0) {
        return { state: ctxUser === expected ? 'verified' : 'mismatch', account: ctxUser };
      }
      try {
        const res = await fetch('/', { credentials: 'same-origin', headers: { 'x-spiferack': '1' } });
        const data = await res.json();
        const fetchedUser = data?.context?.user?.name || data?.user?.name;
        if (typeof fetchedUser === 'string' && fetchedUser.length > 0) {
          return { state: fetchedUser === expected ? 'verified' : 'mismatch', account: fetchedUser };
        }
      } catch {}
      return { state: 'identity-unavailable' };
    }`,
  })
  if (result['state'] !== 'verified') {
    throw new Error(
      `npm browser identity verification failed (${String(result['state'])}).`,
    )
  }
}
