import crypto from 'node:crypto'
import type { BrowserHelpOutcome } from './protocol.mts'

export interface BrowserHelpRequest {
  deadline: number
  helpId: string
  reason: string
  sessionId: string
}

export function createBrowserHelpRequest(config: {
  deadline: number
  reason: string
  sessionId: string
}): BrowserHelpRequest {
  if (config.deadline <= Date.now()) {
    throw new Error('browser help deadline must be in the future')
  }
  return { ...config, helpId: crypto.randomUUID() }
}

export function parseBrowserHelpOutcome(value: unknown): BrowserHelpOutcome {
  if (
    value === 'cancelled' ||
    value === 'completed' ||
    value === 'continued' ||
    value === 'timed_out'
  ) {
    return value
  }
  throw new Error('browser help outcome is invalid')
}
