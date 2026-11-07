import { authHelpText } from '../../run.mts'
import type { BrowserAuthChallenge } from '../../run.mts'

export function npmAuthHelpText(
  challenge: BrowserAuthChallenge,
  account?: string | undefined,
): string {
  if (challenge === 'password') {
    return 'Use the saved npm login in the task window. Password values are never included in browser observations.'
  }
  if (challenge === 'otp') {
    const item =
      account === 'socket-bot' || !account
        ? 'login(npm): socket-bot - Publishing account'
        : `login(npm): ${account}`
    return `Check the npm one-time-code field. If it is blank or stale, open 1Password from Chrome's toolbar or the Dock and select ${item}, tagged service/npm. Use Autofill, then submit the code in the browser.`
  }
  return authHelpText(challenge)
}
