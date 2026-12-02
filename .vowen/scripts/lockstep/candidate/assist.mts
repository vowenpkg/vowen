import {
  localAssistEnabled,
  resolveOdaiBin,
  runOdaiBatch,
} from '../../ai/odai.mts'
import type { LockstepVerificationReport } from './verify.mts'

export async function summarizeLockstepVerification(
  root: string,
  reports: readonly LockstepVerificationReport[],
): Promise<unknown> {
  if (!localAssistEnabled(root)) {
    return { outcome: 'skipped', reason: 'Local assistance is disabled.' }
  }
  const bin = resolveOdaiBin()
  if (!bin) {
    return { outcome: 'skipped', reason: 'Local assistance is unavailable.' }
  }
  const entries = reports.slice(0, 8).map(report => ({
    __proto__: null,
    id: report.plan.id,
    task: 'summarize' as const,
    input: JSON.stringify({
      id: report.plan.id,
      status: report.status,
      messages: report.plan.messages,
      features: report.result.features.slice(0, 40),
      unmappedChanges: report.result.unmappedChanges.slice(0, 100),
    }).slice(0, 16_000),
  }))
  if (entries.length === 0) {
    return { outcome: 'skipped', reason: 'No verification results.' }
  }
  const result = await runOdaiBatch(entries, {
    bin,
    cwd: root,
    timeoutMs: 15_000,
  })
  if (result.outcome !== 'ok') {
    return result
  }
  return {
    outcome: 'ok',
    lines: result.lines.map(line =>
      line.ok &&
      line.value &&
      typeof line.value === 'object' &&
      'summary' in line.value &&
      typeof line.value.summary === 'string'
        ? { id: line.id, summary: line.value.summary.slice(0, 4000) }
        : { id: line.id, unavailable: true },
    ),
  }
}
