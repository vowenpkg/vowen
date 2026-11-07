import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { sleep } from '@fleet/lib-stable/promises/timers'

import { getScriptLogger } from '../../../../process/script-output.mts'
import type { ScriptResult } from '../../../../process/script-result.mts'
import type { BrowserTask } from '../../../../ai/browser/bridge.mts'
import { withBrowserTask } from '../../../../ai/browser/bridge.mts'
import { runCapture } from '../../../shared.mts'
import { npmScratchCwd } from '../../shared.mts'
import { resolveNpmPublishContext } from '../../publish-context.mts'
import type { TrustedPublisherCliArgs } from './arguments.mts'
import { parseTrustedPublisherBindings } from './collection.mts'
import type {
  TrustedPublisherPermissionBinding,
  TrustedPublisherPermissionResult,
} from '../../../../ai/browser/bridge/protocol/contract.mts'
import {
  planTrustedPublisherPermissions,
  sameTrustedPublisherObservation,
  verifiedPermissionDelta,
} from './permissions.mts'
import type { TrustedPublisherPermissionPlan } from './permissions.mts'

interface PermissionCliResult {
  action: string
  afterPermissions?: readonly string[] | undefined
  beforePermissions?: readonly string[] | undefined
  configId?: string | undefined
  outcome: string
  phase: string
  packageName: string
  pending: boolean
  reason?: string | undefined
  saveMayHaveOccurred: boolean
}

class PermissionRegistryAuthError extends Error {}

type EditPermissionsPlan = Extract<
  TrustedPublisherPermissionPlan,
  { action: 'edit-permissions' }
>

type ReadbackPermissionResult = Extract<
  TrustedPublisherPermissionResult,
  { state: 'unknown' | 'verified' }
>

function isPermissionBinding(
  value: unknown,
): value is TrustedPublisherPermissionBinding {
  if (!isPlainObject(value)) {
    return false
  }
  return (
    typeof value['id'] === 'string' &&
    value['provider'] === 'github' &&
    typeof value['repositoryOwner'] === 'string' &&
    typeof value['repositoryName'] === 'string' &&
    typeof value['workflowFilename'] === 'string' &&
    typeof value['environmentName'] === 'string' &&
    Array.isArray(value['permissions']) &&
    value['permissions'].every(
      (permission): permission is string => typeof permission === 'string',
    )
  )
}

function parsePermissionFailure(
  state: unknown,
  value: Record<string, unknown>,
):
  | Extract<
      TrustedPublisherPermissionResult,
      { state: 'blocked' | 'challenge' | 'unknown' }
    >
  | undefined {
  if (value['verified'] !== false || typeof value['reason'] !== 'string') {
    return undefined
  }
  if (state === 'blocked' && value['mutated'] === false) {
    return { state, verified: false, mutated: false, reason: value['reason'] }
  }
  if (state === 'challenge' && typeof value['mutated'] === 'boolean') {
    return {
      state,
      verified: false,
      mutated: value['mutated'],
      reason: value['reason'],
    }
  }
  if (state === 'unknown' && value['mutated'] === true) {
    return { state, verified: false, mutated: true, reason: value['reason'] }
  }
  return undefined
}

function parsePermissionMutationResult(
  input: unknown,
): TrustedPublisherPermissionResult {
  if (!isPlainObject(input)) {
    throw new Error('browser bridge returned an invalid permission result')
  }
  const value = input
  const state = value['state']
  const current = value['current']
  if (
    state === 'verified' &&
    value['verified'] === true &&
    typeof value['mutated'] === 'boolean' &&
    isPermissionBinding(current)
  ) {
    return {
      state,
      verified: true,
      mutated: value['mutated'],
      current,
    }
  }
  const failure = parsePermissionFailure(state, value)
  if (failure) {
    return failure
  }
  throw new Error('browser bridge returned an invalid permission result')
}

function isPermissionAuthFailure(error: unknown): boolean {
  if (error instanceof PermissionRegistryAuthError) {
    return true
  }
  if (!(error instanceof Error)) {
    return false
  }
  // npm and the browser surface report session failures with varied auth wording.
  return /auth|sign.?in|unauthori[sz]ed|session.{0,20}expired|npm.{0,20}login/i.test(
    error.message,
  )
}

async function readPermissionBindings(
  packageName: string,
  phase: string,
): Promise<ReturnType<typeof parseTrustedPublisherBindings>> {
  const { code, stdout } = await runCapture(
    'npm',
    ['trust', 'list', packageName, '--json'],
    npmScratchCwd(),
  )
  let registryError = false
  let authFailure = false
  const jsonStart = stdout.indexOf('{')
  if (jsonStart >= 0) {
    try {
      const payload: unknown = JSON.parse(stdout.slice(jsonStart))
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'error' in payload
      ) {
        registryError = true
        authFailure = /e401|eotp|auth|login|token|otp|two.factor/i.test(
          JSON.stringify(payload.error),
        )
      }
    } catch {}
  }
  if (code !== 0 || registryError) {
    if (authFailure) {
      throw new PermissionRegistryAuthError(
        'npm registry authentication or 2FA session expired',
      )
    }
    throw new Error(`npm registry ${phase} failed`)
  }
  try {
    return parseTrustedPublisherBindings(stdout)
  } catch {
    throw new Error(`npm registry ${phase} returned unreadable publisher data`)
  }
}

function permissionAccessUrl(packageName: string): string {
  return `https://www.npmjs.com/package/${encodeURIComponent(packageName)}/access`
}

async function withPermissionBrowserTask<T>(
  packageName: string,
  run: (task: BrowserTask) => Promise<T>,
): Promise<T> {
  return await withBrowserTask(
    {
      targetUrl: permissionAccessUrl(packageName),
      taskName: resolveNpmPublishContext({
        versionSource: { name: packageName },
      }).taskName,
    },
    run,
  )
}

type PermissionMutationRequest =
  | { kind: 'result'; result: PermissionCliResult }
  | { kind: 'mutation'; mutation: TrustedPublisherPermissionResult }

async function requestPermissionMutation(config: {
  packageName: string
  plan: EditPermissionsPlan
  result: PermissionCliResult
}): Promise<PermissionMutationRequest> {
  const { packageName, plan, result } = config
  const uncertainResult = {
    ...result,
    phase: 'mutation',
    outcome: 'unknown',
    pending: true,
    saveMayHaveOccurred: true,
  }
  try {
    const response = await withPermissionBrowserTask(
      packageName,
      async task =>
        await task.action('npm.trusted-publisher.permissions', plan.input),
    )
    const mutation = parsePermissionMutationResult(response)
    return { kind: 'mutation', mutation }
  } catch (error) {
    const authFailure = isPermissionAuthFailure(error)
    return {
      kind: 'result',
      result: {
        ...uncertainResult,
        outcome: authFailure ? 'auth-failed' : 'unknown',
        reason: authFailure
          ? 'npm browser or registry authentication expired; restore the session and inspect current state before resuming'
          : 'browser bridge ended during mutation; inspect current npm state before retrying',
      },
    }
  }
}

function knownPermissionMutationResult(
  result: PermissionCliResult,
  mutation: TrustedPublisherPermissionResult,
): PermissionCliResult | undefined {
  const state = mutation['state']
  if (state === 'challenge') {
    return {
      ...result,
      phase: 'mutation',
      outcome: 'challenge',
      pending: true,
      saveMayHaveOccurred: mutation['mutated'],
      reason: mutation['reason'],
    }
  }
  if (state === 'blocked') {
    return {
      ...result,
      phase: 'post-mutation-read',
      outcome: 'blocked',
      pending: true,
      saveMayHaveOccurred: false,
      reason:
        typeof mutation['reason'] === 'string'
          ? mutation['reason']
          : 'browser bridge blocked the permission edit',
    }
  }
  return undefined
}

async function verifyPermissionMutation(config: {
  packageName: string
  bindings: ReturnType<typeof parseTrustedPublisherBindings>
  plan: EditPermissionsPlan
  result: PermissionCliResult
  mutation: ReadbackPermissionResult
}): Promise<PermissionCliResult> {
  const { packageName, bindings, plan, result, mutation } = config
  let after: ReturnType<typeof parseTrustedPublisherBindings>
  try {
    after = await readPermissionBindings(packageName, 'post-mutation read')
  } catch (error) {
    const authFailure = isPermissionAuthFailure(error)
    return {
      ...result,
      phase: 'post-mutation-read',
      outcome: authFailure ? 'auth-failed' : 'unknown',
      pending: true,
      saveMayHaveOccurred: mutation['mutated'],
      reason: authFailure
        ? 'npm registry authentication expired after mutation; restore the session and inspect current state before resuming'
        : 'npm registry readback failed after mutation; inspect current state before retrying',
    }
  }
  const verified =
    mutation['state'] === 'verified' &&
    mutation['verified'] === true &&
    verifiedPermissionDelta({
      before: bindings,
      after,
      expected: plan.input.expected,
    })
  return {
    ...result,
    phase: verified ? 'complete' : 'post-mutation-read',
    outcome: verified
      ? 'verified'
      : mutation['state'] === 'verified'
        ? 'registry-readback-mismatch'
        : 'unknown',
    pending: !verified,
    saveMayHaveOccurred: mutation['mutated'],
    ...(verified
      ? {}
      : {
          reason:
            mutation['state'] === 'unknown'
              ? mutation['reason']
              : 'browser and registry reads did not prove the permission edit',
        }),
  }
}

async function executePermissionPlan(config: {
  args: TrustedPublisherCliArgs
  packageName: string
  bindings: ReturnType<typeof parseTrustedPublisherBindings>
  plan: ReturnType<typeof planTrustedPublisherPermissions>
  result: PermissionCliResult
}): Promise<PermissionCliResult> {
  const { args, packageName, bindings, plan, result } = config
  if (plan.action !== 'edit-permissions' || !args.drive) {
    return result
  }
  const latest = await readPermissionBindings(packageName, 'pre-mutation read')
  if (!sameTrustedPublisherObservation(bindings, latest)) {
    return {
      ...result,
      action: 'blocked',
      outcome: 'changed-before-mutation',
      pending: true,
      reason:
        'registry observation changed before mutation; rerun to plan from the fresh state',
    }
  }
  const mutationResult = await requestPermissionMutation({
    packageName,
    plan,
    result,
  })
  if (mutationResult.kind === 'result') {
    return mutationResult.result
  }
  if (
    mutationResult.mutation['state'] === 'blocked' ||
    mutationResult.mutation['state'] === 'challenge'
  ) {
    const knownResult = knownPermissionMutationResult(
      result,
      mutationResult.mutation,
    )
    return knownResult ?? result
  }
  return await verifyPermissionMutation({
    bindings,
    mutation: mutationResult.mutation,
    packageName,
    plan,
    result,
  })
}

async function processPermissionPackage(config: {
  args: TrustedPublisherCliArgs
  packageName: string
}): Promise<PermissionCliResult> {
  const { args, packageName } = config
  let result: PermissionCliResult = {
    action: 'blocked',
    outcome: 'blocked',
    phase: 'initial-read',
    packageName,
    pending: false,
    saveMayHaveOccurred: false,
  }
  try {
    const bindings = await readPermissionBindings(packageName, 'initial read')
    const plan = planTrustedPublisherPermissions({
      bindings,
      configId: args.configId,
      packageName,
    })
    result = {
      action: plan.action,
      ...(plan.action === 'noop'
        ? {
            configId: plan.current.id,
            beforePermissions: plan.current.permissions,
            afterPermissions: plan.current.permissions,
          }
        : {}),
      ...(plan.action === 'edit-permissions'
        ? {
            configId: plan.input.expected.id,
            beforePermissions: plan.previousPermissions,
            afterPermissions: plan.desiredPermissions,
          }
        : {}),
      ...(plan.action === 'blocked' ? { reason: plan.reason } : {}),
      outcome:
        plan.action === 'noop'
          ? 'verified-noop'
          : plan.action === 'edit-permissions'
            ? args.drive
              ? 'pending'
              : 'planned'
            : 'blocked',
      phase:
        plan.action === 'noop'
          ? 'complete'
          : args.drive
            ? 'pre-mutation-read'
            : 'plan',
      packageName,
      pending: plan.action !== 'noop',
      saveMayHaveOccurred: false,
    }
    return await executePermissionPlan({
      args,
      bindings,
      packageName,
      plan,
      result,
    })
  } catch (error) {
    const authFailure = isPermissionAuthFailure(error)
    return {
      ...result,
      outcome: authFailure ? 'auth-failed' : 'blocked',
      pending: true,
      reason: authFailure
        ? 'npm browser or registry authentication expired; restore the session before resuming'
        : 'permission run stopped before verified completion; inspect current npm state before retrying',
    }
  }
}

export async function runTrustedPublisherPermissionMode(config: {
  args: TrustedPublisherCliArgs
  packages: readonly string[]
}): Promise<ScriptResult> {
  const uniquePackages = [...new Set(config.packages)]
  const results: PermissionCliResult[] = []
  const outputLogger = getScriptLogger()
  for (let i = 0; i < uniquePackages.length; i += 1) {
    const packageName = uniquePackages[i]!
    const result = await processPermissionPackage({
      args: config.args,
      packageName,
    })
    results.push(result)
    outputLogger.log(JSON.stringify(result))
    if (result.outcome === 'auth-failed' || result.outcome === 'challenge') {
      break
    }
    if (i < uniquePackages.length - 1) {
      await sleep(2000)
    }
  }
  const counts = results.reduce<Record<string, number>>((total, item) => {
    total[item.outcome] = (total[item.outcome] ?? 0) + 1
    return total
  }, {})
  const pendingPackages = [
    ...results
      .filter(item => !['verified', 'verified-noop'].includes(item.outcome))
      .map(item => item.packageName),
    ...uniquePackages.slice(results.length),
  ]
  outputLogger.log(JSON.stringify({ counts, pendingPackages }))
  const failed = results.some(
    item => !['verified', 'verified-noop', 'planned'].includes(item.outcome),
  )
  return {
    data: { counts, pendingPackages, results },
    exitCode: failed ? 1 : 0,
  }
}
