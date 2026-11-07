/**
 * @file Gives Slack reads one adapter contract across browser control backends.
 */

import { errorMessage } from '@fleet/lib-stable/errors/message'

import { readSlackThroughChromeDevTools } from './browser.mts'
import { SlackSignInRequiredError } from './browser/errors.mts'
import { readSlackThroughKeelBridge } from './browser-bridge.mts'

export { SlackSignInRequiredError } from './browser/errors.mts'

export async function readSlackBrowser(
  name: 'read_channel' | 'read_thread',
  args: Record<string, unknown>,
  options?: { readonly signal?: AbortSignal | undefined } | undefined,
): Promise<string> {
  const request = { __proto__: null, name, args, ...options }
  const failures: string[] = []
  const adapters = [
    {
      name: 'Chrome DevTools MCP',
      read: readSlackThroughChromeDevTools,
    },
    {
      name: 'Keel Browser Bridge',
      read: readSlackThroughKeelBridge,
    },
  ] as const
  for (let index = 0, { length } = adapters; index < length; index += 1) {
    const adapter = adapters[index]!
    try {
      return await adapter.read(request)
    } catch (error) {
      request.signal?.throwIfAborted()
      if (error instanceof SlackSignInRequiredError) {
        throw error
      }
      failures.push(`${adapter.name}: ${errorMessage(error)}`)
    }
  }
  throw new Error(`Slack browser read failed. ${failures.join('; ')}`)
}
