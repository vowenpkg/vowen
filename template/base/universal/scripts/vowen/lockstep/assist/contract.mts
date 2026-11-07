import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

import { resolveOdaiBin } from '../../ai/odai.mts'

/**
 * Transport types describe the public odai boundary. Odai owns validation.
 */
export interface WorkItem {
  version: 1
  row: {
    id: string
    kind: string
    materialization: 'full' | 'sparse'
    upstream: string
    baseSha: string
    targetSha: string
    localAreas: string[]
    testAreas: string[]
    deviations: string[]
    sparseCone: string[]
  }
  evidence: Array<{
    id: string
    side: 'upstream' | 'local' | 'test'
    path: string
    sha: string
    startLine: number
    text: string
  }>
  truncated: boolean
}

export interface Analysis {
  verdict: 'port' | 'no-change' | 'abstain'
  facts: Array<{
    description: string
    evidenceId: string
    startLine: number
    endLine: number
  }>
  patches: Array<{ path: string; patch: string }>
  questions: string[]
}

export interface Contract {
  parseLockstepInput: (input: unknown) => WorkItem
  validateLockstepAnalysis: (input: WorkItem, output: unknown) => Analysis
}

export async function loadContract(): Promise<Contract> {
  const specifier = '@fleet/odai/node'
  const bin = resolveOdaiBin()
  const entry = bin
    ? pathToFileURL(createRequire(realpathSync(bin)).resolve(specifier)).href
    : specifier
  const api = (await import(entry)) as Partial<Contract>
  if (
    typeof api.parseLockstepInput !== 'function' ||
    typeof api.validateLockstepAnalysis !== 'function'
  ) {
    throw new Error(
      'Install an odai version exposing the lockstep validators through @fleet/odai/node.',
    )
  }
  return api as Contract
}
