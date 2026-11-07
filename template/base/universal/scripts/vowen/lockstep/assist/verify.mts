import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { strictDelete } from '../../fs/strict.mts'
import { gitIn } from '../git.mts'
import { prepare } from './prepare.mts'
import { copyTracked, copyUpstream } from './copy.mts'
import type { PrepareConfig } from './prepare.mts'
import type { Contract, WorkItem } from './contract.mts'
import { editablePath, within } from './paths.mts'

export interface VerificationConfig extends Omit<PrepareConfig, 'row'> {
  input: unknown
  result: unknown
  checks: string[][]
  timeoutMs: number
}

export function trustedChecks(value: unknown): string[][] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
    throw new Error(
      'Provide 1–16 trusted command arrays through --checks. Model output never supplies commands.',
    )
  }
  return value.map(command => {
    if (
      !Array.isArray(command) ||
      command.length === 0 ||
      command.some(arg => typeof arg !== 'string' || !arg || arg.includes('\0'))
    ) {
      throw new Error(
        'Each trusted check must be a nonempty executable-and-arguments array.',
      )
    }
    return command as string[]
  })
}

function checkPatch(
  patch: { path: string; patch: string },
  input: WorkItem,
): void {
  editablePath(patch.path, input.row)
  const headers = patch.patch
    .split(/\r?\n/u)
    .filter(line => line.startsWith('--- ') || line.startsWith('+++ '))
  if (
    headers.length !== 2 ||
    (headers[0] !== `--- a/${patch.path}` && headers[0] !== '--- /dev/null') ||
    headers[1] !== `+++ b/${patch.path}`
  ) {
    throw new Error(
      'Each patch must update or add exactly one ordinary file with plain headers.',
    )
  }
  if (
    /^(?:GIT binary patch|copy |deleted file mode|new file mode|new mode|old mode|rename )/mu.test(
      patch.patch,
    )
  ) {
    throw new Error(
      'Renames, modes, deletions, and binary patches require manual review.',
    )
  }
  if (
    within(patch.path, input.row.testAreas) &&
    patch.patch
      .split(/\r?\n/u)
      .some(line => line.startsWith('-') && !line.startsWith('--- '))
  ) {
    throw new Error(
      'Automated test patches must be additive. Review assertion changes manually.',
    )
  }
}

export async function verify(config: VerificationConfig, contract: Contract) {
  const input = contract.parseLockstepInput(config.input)
  const result = contract.validateLockstepAnalysis(input, config.result)
  const checks = trustedChecks(config.checks)
  if (result.verdict !== 'port') {
    return {
      __proto__: null,
      verified: false,
      verdict: result.verdict,
      checks: [],
    }
  }
  for (let i = 0, { length } = result.patches; i < length; i += 1) {
    checkPatch(result.patches[i]!, input)
  }
  const fresh = prepare({
    ...config,
    row: input.row.id,
  })
  if (!isDeepStrictEqual(input, contract.parseLockstepInput(fresh))) {
    throw new Error(
      'Evidence is stale or the prepared scope differs from the manifest and trusted CLI mappings.',
    )
  }
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'keel-lockstep-'))
  const workspace = path.join(temporary, 'workspace')
  try {
    await mkdir(workspace)
    await copyTracked(config.repo, workspace)
    await copyUpstream(config.repo, workspace, input)
    gitIn(workspace, ['init', '--quiet'])
    const patchPath = path.join(temporary, 'proposal.patch')
    await writeFile(
      patchPath,
      result.patches.map(patch => patch.patch).join('\n'),
      'utf8',
    )
    gitIn(workspace, ['apply', '--check', '--', patchPath])
    gitIn(workspace, ['apply', '--', patchPath])
    const runs = checks.map(command => {
      const run = spawnSync(command[0]!, command.slice(1), {
        cwd: workspace,
        shell: false,
        timeout: config.timeoutMs,
        stdioString: true,
      })
      return {
        __proto__: null,
        command,
        exitCode: run.status,
        signal: run.signal,
        error: run.error?.message,
        stdout: String(run.stdout ?? '').slice(-16_000),
        stderr: String(run.stderr ?? '').slice(-16_000),
      }
    })
    return {
      __proto__: null,
      verified: runs.every(run => run.exitCode === 0 && !run.error),
      verdict: result.verdict,
      checks: runs,
    }
  } finally {
    await strictDelete(temporary, { base: os.tmpdir() })
  }
}
