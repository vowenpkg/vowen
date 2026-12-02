import { detectAgent as detectRunningAgent } from '../../../packages/pasta/src/detect-agent.mts'

export interface AgentInfo {
  name?: string
}

let detectedAgent: AgentInfo | undefined

export function getAgent(): AgentInfo {
  if (detectedAgent === undefined) {
    const detected = detectRunningAgent()
    detectedAgent = detected.isAgent ? { name: detected.agent } : {}
  }
  return detectedAgent
}

export function isAgent(): boolean {
  return getAgent().name !== undefined
}
