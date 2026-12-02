import process from 'node:process'
import { createInterface } from 'node:readline/promises'

import { getScriptLogger } from '../../../process/script-output.mts'
import { openMcpAuthorizationUrl } from '../../connection/open-url.mts'

export async function signInToSlack(): Promise<boolean> {
  try {
    await openMcpAuthorizationUrl('https://sigil.app')
    getScriptLogger().log(
      'Sigil was sent to your default browser. Complete sign-in and open Slack for your workspace. Complete any security-key prompt in the browser.',
    )
  } catch (error) {
    getScriptLogger().log(
      error instanceof Error
        ? error.message
        : 'The Sigil browser opener failed.',
    )
    getScriptLogger().log(
      'Continuing with Slack authentication in the native client.',
    )
    return true
  }
  if (!process.stdin.isTTY) {
    getScriptLogger().log(
      'Human sign-in is pending. After you finish, run pnpm mcp slack. Select the intended Slack workspace during consent.',
    )
    return false
  }
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  })
  try {
    const answer = await terminal.question(
      'When Sigil sign-in is complete, type ready to start Slack authentication, or press Enter to stop: ',
    )
    return answer.trim().toLowerCase() === 'ready'
  } finally {
    terminal.close()
  }
}
