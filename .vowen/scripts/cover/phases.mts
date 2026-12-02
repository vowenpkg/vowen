import { performance } from 'node:perf_hooks'
import { stripVTControlCharacters } from 'node:util'

import { debugNs } from './debug.mts'

const phases: Array<{ name: string; wallMs: number }> = []

export function coveragePhaseTimings(): ReadonlyArray<{
  name: string
  wallMs: number
}> {
  return phases
}

export function reportCoverageSuiteTiming(output: string): void {
  const lines = stripVTControlCharacters(output).split(/\r?\n/u)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const text = lines[index]!.trim()
    if (/^(?:Duration|Test Files|Tests)\s/u.test(text)) {
      debugNs('vowen:cover', `[cover:vitest] ${text}`)
    }
  }
}

export function startCoveragePhase(name: string): () => void {
  const startedAt = performance.now()
  debugNs('vowen:cover', `[cover:phase] ${name} started`)
  return () => {
    const elapsedMs = Math.round(performance.now() - startedAt)
    phases.push({ name, wallMs: elapsedMs })
    debugNs('vowen:cover', `[cover:phase] ${name} finished wallMs=${elapsedMs}`)
  }
}

export async function measureCoveragePhase<T>(
  name: string,
  action: () => Promise<T>,
): Promise<T> {
  const finish = startCoveragePhase(name)
  try {
    return await action()
  } finally {
    finish()
  }
}
