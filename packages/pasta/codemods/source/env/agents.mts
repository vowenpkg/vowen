/**
 * @file AI coding-agent detection backed by Vowen's shared environment
 *   detector. std-env remains available for its other environment utilities.
 */

import { detectAgent as detectRunningAgent } from '../../../../../catalog/utilities/detect-agent.mjs'

import type { AgentInfo } from '../external/std-env.js'

export type { AgentInfo, AgentName } from '../external/std-env.js'

let detectedAgent: AgentInfo | undefined

/**
 * Returns the detected AI coding agent's info, memoized on first call.
 *
 * @example
 *   ;```typescript
 *   import { getAgent } from '@vowen/utilities/env/agents'
 *
 *   const { name } = getAgent() // e.g. 'claude-code', or undefined
 *   ```
 *
 * @returns The agent info; its `name` is `undefined` outside an agent-driven
 *   run.
 */
export function getAgent(): AgentInfo {
  if (detectedAgent === undefined) {
    const detected = detectRunningAgent()
    detectedAgent = detected.isAgent ? { name: detected.agent } : {}
  }
  return detectedAgent
}

/**
 * Returns whether this process is running under an AI coding agent.
 *
 * @example
 *   ;```typescript
 *   import { isAgent } from '@vowen/utilities/env/agents'
 *
 *   if (isAgent()) {
 *     console.log('Driven by an AI coding agent')
 *   }
 *   ```
 *
 * @returns `true` when an agent environment is detected, `false` otherwise
 */
export function isAgent(): boolean {
  return getAgent().name !== undefined
}
