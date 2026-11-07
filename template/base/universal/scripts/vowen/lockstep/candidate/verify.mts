import crypto from 'node:crypto'
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { strictDelete } from '../../fs/strict.mts'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import {
  releaseWorktreeReservation,
  removeWorktree,
  worktreePathFor,
} from '../../git/worktree.mts'
import { gitIn } from '../git.mts'
import {
  hashLockstepInputs,
  lockstepInputPath,
} from '../verification/inputs.mts'
import {
  isLockstepAdapterResult,
  lockstepAdapterPassed,
} from '../verification/schema.mts'
import type {
  LockstepAdapterInput,
  LockstepAdapterResult,
  LockstepVerification,
} from '../verification/schema.mts'
import type { LockstepCandidatePlan } from './plan.mts'

export interface LockstepVerificationReport {
  version: 1
  plan: LockstepCandidatePlan
  inputHash: string
  status: 'passed' | 'failed' | 'unknown'
  result: LockstepAdapterResult
}

export function lockstepVerificationReportPath(
  root: string,
  id: string,
): string {
  return path.join(
    root,
    '.cache',
    'keel',
    'lockstep',
    `${crypto.createHash('sha256').update(id).digest('hex')}.json`,
  )
}

export function lockstepVerificationContext(
  plan: LockstepCandidatePlan,
  verification: LockstepVerification,
): unknown {
  return {
    baseline: plan.baselineSha,
    candidate: plan.candidateSha,
    tag: plan.candidateTag,
    id: plan.id,
    policy: plan.policy,
    verification,
  }
}

export function lockstepVerificationIsCurrent(
  root: string,
  report: LockstepVerificationReport,
  verification: LockstepVerification,
  candidateSha: string,
): boolean {
  return (
    report.version === 1 &&
    report.status === 'passed' &&
    report.plan.eligible &&
    report.plan.candidateSha === candidateSha &&
    lockstepAdapterPassed(report.result) &&
    report.inputHash ===
      hashLockstepInputs(
        root,
        verification,
        lockstepVerificationContext(report.plan, verification),
      )
  )
}

export async function runLockstepAdapter(
  root: string,
  verification: LockstepVerification,
  input: LockstepAdapterInput,
  scratch: string,
): Promise<LockstepAdapterResult> {
  const script = lockstepInputPath(root, verification.script)
  const inputPath = path.join(scratch, 'input.json')
  const reportPath = path.join(scratch, 'result.json')
  writeFileSync(inputPath, JSON.stringify(input), { mode: 0o600 })
  const processResult = await spawn(
    process.execPath,
    [script, '--input', inputPath, '--report', reportPath],
    {
      cwd: root,
      timeout: (verification.timeout_seconds ?? 300) * 1000,
      throws: false,
      stdio: 'pipe',
    },
  )
  if (processResult.code !== 0) {
    return {
      status: 'failed',
      features: [],
      unmappedChanges: input.changedFiles,
    }
  }
  if (statSync(reportPath).size > 4 * 1024 * 1024) {
    throw new Error('Lockstep adapter report exceeds 4 MiB.')
  }
  const bytes = readFileSync(reportPath)
  const result: unknown = JSON.parse(bytes.toString('utf8'))
  if (!isLockstepAdapterResult(result)) {
    throw new Error(
      'Invalid lockstep adapter report. Fix: return the documented result schema.',
    )
  }
  return result
}

export async function verifyLockstepCandidate(
  root: string,
  plan: LockstepCandidatePlan,
  verification: LockstepVerification,
): Promise<LockstepVerificationReport> {
  const filename = lockstepVerificationReportPath(root, plan.id)
  mkdirSync(path.dirname(filename), { recursive: true })
  const lockPath = `${filename}.lock`
  const lock = openSync(lockPath, 'wx', 0o600)
  try {
    writeFileSync(filename, JSON.stringify({ version: 1, status: 'unknown' }), {
      mode: 0o600,
    })
    return await executeLockstepVerification(root, plan, verification)
  } catch (error) {
    writeFileSync(filename, JSON.stringify({ version: 1, status: 'unknown' }), {
      mode: 0o600,
    })
    throw error
  } finally {
    closeSync(lock)
    await strictDelete(lockPath, { base: path.dirname(lockPath) })
  }
}

export async function executeLockstepVerification(
  root: string,
  plan: LockstepCandidatePlan,
  verification: LockstepVerification,
): Promise<LockstepVerificationReport> {
  const context = lockstepVerificationContext(plan, verification)
  const inputHash = hashLockstepInputs(root, verification, context)
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'lockstep-adapter-'))
  const reserved: string[] = []
  const created: string[] = []
  const failures: unknown[] = []
  let verified: LockstepVerificationReport | undefined
  try {
    const baseline = worktreePathFor('lockstep-baseline')
    reserved.push(baseline)
    const candidate = worktreePathFor('lockstep-candidate')
    reserved.push(candidate)
    for (const [directory, sha] of [
      [baseline, plan.baselineSha],
      [candidate, plan.candidateSha],
    ]) {
      gitIn(plan.checkout, [
        '-c',
        `core.hooksPath=${scratch}`,
        'worktree',
        'add',
        '--detach',
        directory!,
        sha!,
      ])
      created.push(directory!)
    }
    const input: LockstepAdapterInput = {
      version: 1,
      id: plan.id,
      repoRoot: root,
      baseline: { sha: plan.baselineSha, path: baseline },
      candidate: {
        sha: plan.candidateSha,
        path: candidate,
        tag: plan.candidateTag,
        publishedAt: plan.publishedAt,
        eligible: plan.eligible,
      },
      changedFiles: plan.changedFiles,
    }
    const result = await runLockstepAdapter(root, verification, input, scratch)
    const unchanged =
      inputHash === hashLockstepInputs(root, verification, context) &&
      created.every(
        directory =>
          gitIn(directory, [
            'status',
            '--porcelain',
            '--untracked-files=all',
            '--ignored=matching',
          ]).trim() === '' &&
          gitIn(directory, ['rev-parse', 'HEAD']).trim() ===
            (directory === baseline ? plan.baselineSha : plan.candidateSha),
      )
    const status = !unchanged
      ? 'failed'
      : lockstepAdapterPassed(result) && plan.eligible
        ? 'passed'
        : result.status === 'failed'
          ? 'failed'
          : 'unknown'
    const report: LockstepVerificationReport = {
      version: 1,
      plan,
      inputHash,
      status,
      result,
    }
    const filename = lockstepVerificationReportPath(root, plan.id)
    mkdirSync(path.dirname(filename), { recursive: true })
    writeFileSync(filename, JSON.stringify(report, undefined, 2), {
      mode: 0o600,
    })
    verified = report
  } catch (error) {
    failures.push(error)
  }
  failures.push(
    ...(await cleanupLockstepVerification({
      checkout: plan.checkout,
      created,
      reserved,
      scratch,
    })),
  )
  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      'Lockstep verification or cleanup failed.',
    )
  }
  return verified!
}

export async function cleanupLockstepVerification(config: {
  checkout: string
  created: string[]
  reserved: string[]
  scratch: string
  remove?: typeof removeWorktree | undefined
  release?: typeof releaseWorktreeReservation | undefined
  deleteScratch?: typeof strictDelete | undefined
}): Promise<unknown[]> {
  const { checkout, created, reserved, scratch } = config
  const remove = config.remove ?? removeWorktree
  const release = config.release ?? releaseWorktreeReservation
  const deleteScratch = config.deleteScratch ?? strictDelete
  const failures: unknown[] = []
  const reversed = created.toReversed()
  for (let index = 0, { length } = reversed; index < length; index += 1) {
    const directory = reversed[index]!
    try {
      const outcome = remove(checkout, directory, { force: true })
      if (outcome !== 'removed') {
        throw new Error(
          `Cannot remove lockstep worktree: ${directory} (${outcome})`,
        )
      }
    } catch (error) {
      failures.push(error)
    }
  }
  for (let i = 0, { length } = reserved; i < length; i += 1) {
    const directory = reserved[i]!
    try {
      release(directory)
    } catch (error) {
      failures.push(error)
    }
  }
  try {
    await deleteScratch(scratch, { base: os.tmpdir() })
  } catch (error) {
    failures.push(error)
  }
  return failures
}
