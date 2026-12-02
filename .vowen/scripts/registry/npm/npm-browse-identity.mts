import { browseHandoffContinued } from '../../browser/browse/task.mts'
import type { BrowseTask } from '../../browser/browse/task.mts'

export { browseHandoffContinued }

/**
 * Verify the signed-in npm identity on the Browse-owned page.
 */
export async function verifyNpmBrowseIdentity(
  task: BrowseTask,
  expectedAccount: string,
): Promise<void> {
  if (!/^[a-z0-9][a-z0-9._-]{0,213}$/iu.test(expectedAccount)) {
    throw new Error('Expected npm account is missing or invalid.')
  }
  const challenge = await task.call<Record<string, unknown>>('eval', {
    expression: `() => {
      const body = document.body?.innerText || '';
      const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="code" i],input[aria-label*="one-time" i]')].filter(input => input.getClientRects().length > 0);
      return { state: location.pathname.startsWith('/escalate') || otp.length === 1 || /verify you are human|checking your browser|cloudflare|captcha|security check/i.test(body) ? 'challenge' : 'clear' };
    }`,
  })
  if (challenge['state'] === 'challenge') {
    const result = await task.handoff(
      'Complete npm human verification in Chrome, including any OTP. Vowen does not read or submit OTP codes.',
    )
    if (!browseHandoffContinued(result)) {
      throw new Error('npm browser verification handoff did not complete.')
    }
  }
  const read = async () =>
    await task.call<Record<string, unknown>>('eval', {
      expression: `arg => {
        if (location.origin !== 'https://www.npmjs.com') return { state: 'wrong-origin' };
        const menus = [...document.querySelectorAll('button[aria-label="Profile menu"]')].filter(button => button.getClientRects().length > 0 && button.closest('nav'));
        if (menus.length !== 1) return { state: 'identity-unavailable' };
        const menu = menus[0];
        if (menu.getAttribute('aria-expanded') !== 'true') { menu.click(); return { state: 'preparing' }; }
        const nav = menu.closest('nav');
        const route = anchor => { const url = new URL(anchor.href, location.href); return url.origin === location.origin && !url.search && !url.hash && !url.username && !url.password ? url.pathname : ''; };
        const links = [...nav.querySelectorAll('a[href]')].filter(anchor => anchor.getClientRects().length > 0);
        const accounts = links.filter(anchor => anchor.textContent.trim() === 'Account');
        const profiles = links.filter(anchor => anchor.textContent.trim() === 'Profile');
        const signouts = links.filter(anchor => anchor.textContent.trim() === 'Sign Out');
        if (accounts.length !== 1 || profiles.length !== 1 || signouts.length !== 1) return { state: 'identity-ambiguous' };
        const match = /^\\/settings\\/([a-z0-9][a-z0-9._-]{0,213})\\/profile$/i.exec(route(accounts[0]));
        const account = match?.[1];
        if (!account || account === 'self' || route(profiles[0]) !== '/~' + account || route(signouts[0]) !== '/logout') return { state: 'identity-ambiguous' };
        return { state: account === arg.account ? 'verified' : 'mismatch', account };
      }`,
      arg: { account: expectedAccount },
    })
  let result = await read()
  if (result['state'] === 'preparing') {
    result = await read()
  }
  if (result['state'] !== 'verified') {
    throw new Error(
      `npm browser identity verification failed (${String(result['state'])}).`,
    )
  }
}
