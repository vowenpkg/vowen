import { isPlainObject } from '../../../../objects/plain-object.mts'
import { sleep } from '../../../../promises/timers.mts'

import { getScriptLogger } from '../../../../process/script-output.mts'
import type { ScriptResult } from '../../../../process/script-result.mts'
import type { BrowseTask } from '../../../../browser/browse/task.mts'
import { withBrowseTask } from '../../../../browser/browse/task.mts'
import { runCapture } from '../../../shared.mts'
import { npmScratchCwd } from '../../shared.mts'
import { npmWhoami } from '../../auth-identity.mts'
import {
  browseHandoffContinued,
  verifyNpmBrowseIdentity,
} from '../../npm-browse-identity.mts'
import { readNpmAccessContext } from '../../web-context.mts'
import type { TrustedPublisherCliArgs } from './arguments.mts'
import { parseTrustedPublisherBindings } from './collection.mts'
import type {
  TrustedPublisherPermissionBinding,
  TrustedPublisherPermissionResult,
} from './permissions-types.mts'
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
    throw new Error('Browse returned an invalid permission result')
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
  throw new Error('Browse returned an invalid permission result')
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
  run: (task: BrowseTask, expectedAccount: string) => Promise<T>,
): Promise<T> {
  const expectedAccount = await npmWhoami()
  if (!expectedAccount) {
    throw new Error('npm CLI identity is unavailable; refusing browser task.')
  }
  return await withBrowseTask(
    {
      allowedOrigins: ['https://www.npmjs.com'],
      group: 'npm-trusted-publisher-permissions',
      targetUrl: permissionAccessUrl(packageName),
    },
    async task => {
      await verifyNpmBrowseIdentity(task, expectedAccount)
      return await run(task, expectedAccount)
    },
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
      async (task, expectedAccount) =>
        await applyPermissionTask(
          task,
          plan.input.packageName,
          plan.input.expected,
          expectedAccount,
        ),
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
          : 'Browse ended during mutation; inspect current npm state before retrying',
      },
    }
  }
}

async function applyPermissionTask(
  task: BrowseTask,
  packageName: string,
  expected: TrustedPublisherPermissionBinding,
  expectedAccount: string,
): Promise<unknown> {
  const ctxResult = await readNpmAccessContext(task, packageName)
  if (ctxResult.state === 'challenge') {
    return {
      state: 'challenge',
      verified: false,
      mutated: false,
      reason: 'npm verification challenge encountered before editing permissions',
    }
  }
  const selected = await task.call<Record<string, unknown>>('eval', {
    expression: `arg => {
      if (location.origin !== 'https://www.npmjs.com' || location.pathname !== '/package/' + encodeURIComponent(arg.packageName) + '/access') return { state: 'wrong-page' };
      const visible = el => el.getClientRects().length > 0;
      const selector = '[id="github-' + arg.id + '-repoInfo"]';
      const rows = [...document.querySelectorAll(selector)];
      if (rows.length !== 1) return { state: 'identity-ambiguous' };
      const repo = rows[0], scope = repo.parentElement, wrapper = scope?.parentElement;
      const environment = scope?.querySelector('[id="github-' + arg.id + '-envName"]');
      const workflow = scope?.querySelector('[id="github-' + arg.id + '-workflowName"]');
      const permissions = [...(scope?.querySelectorAll('span') || [])].filter(el => /^Permissions\\s*:?$/i.test(el.textContent.trim()));
      if (!scope || !wrapper || !environment || !workflow || permissions.length !== 1 || repo.textContent.trim() !== arg.owner + '/' + arg.repo || environment.textContent.trim() !== arg.environment || workflow.textContent.trim() !== arg.workflow) return { state: 'observation-mismatch' };
      const buttons = [...wrapper.querySelectorAll('button')].filter(button => visible(button) && (button.textContent || '').trim() === 'Edit' && (button.getAttribute('aria-describedby') || '').split(/\\s+/).includes(repo.id) && (button.getAttribute('aria-describedby') || '').split(/\\s+/).includes(workflow.id));
      if (buttons.length !== 1) return { state: 'edit-ambiguous' };
      buttons[0].click(); document.documentElement.dataset['vowenNpmPermissionEdit'] = arg.id;
      return { state: 'edit-selected' };
    }`,
    arg: {
      id: expected.id,
      owner: expected.repositoryOwner,
      repo: expected.repositoryName,
      workflow: expected.workflowFilename,
      environment: expected.environmentName,
      packageName,
    },
  })
  if (selected['state'] !== 'edit-selected') {
    return {
      state: 'blocked',
      verified: false,
      mutated: false,
      reason: `npm publisher row could not be bound (${String(selected['state'])})`,
    }
  }
  const saved = await task.call<Record<string, unknown>>('eval', {
    expression: `arg => {
      if (location.origin !== 'https://www.npmjs.com' || location.pathname !== '/package/' + encodeURIComponent(arg.packageName) + '/access') return { state: 'wrong-page' };
      const form = document.querySelector('[name="repositoryOwner"]')?.form;
      if (!form || document.documentElement.dataset['vowenNpmPermissionEdit'] !== arg.id) return { state: 'form-missing' };
      const field = name => { const all = [...form.querySelectorAll('[name="' + name + '"]')]; return all.length === 1 ? all[0] : undefined; };
      const owner = field('repositoryOwner'), repo = field('repositoryName'), workflow = field('workflowName'), environment = field('githubEnvironmentName');
      const publish = form.querySelector('#oidc-allow-publish'), dist = form.querySelector('#oidc-allow-manage-dist-tags');
      if (!owner || !repo || !workflow || !environment || !publish || !dist || owner.value !== arg.owner || repo.value !== arg.repo || workflow.value !== arg.workflow || environment.value !== arg.environment || publish.checked !== arg.permissions.includes('createPackage') || dist.checked !== arg.permissions.includes('manageDistTags')) return { state: 'observation-mismatch' };
      const buttons = [...form.querySelectorAll('button,input[type="submit"]')].filter(el => el.getClientRects().length > 0 && (el.getAttribute('aria-label') || el.textContent || el.value || '').trim() === 'Save changes');
      if (buttons.length !== 1 || buttons[0].disabled) return { state: 'save-control-mismatch' };
      if (!dist.checked) dist.click();
      if (!dist.checked || publish.checked !== arg.permissions.includes('createPackage')) return { state: 'checkbox-mismatch' };
      buttons[0].click(); return { state: 'saving' };
    }`,
    arg: {
      id: expected.id,
      owner: expected.repositoryOwner,
      repo: expected.repositoryName,
      workflow: expected.workflowFilename,
      environment: expected.environmentName,
      permissions: [...expected.permissions],
      packageName,
    },
  })
  if (saved['state'] !== 'saving') {
    return {
      state: 'blocked',
      verified: false,
      mutated: false,
      reason: `npm permission form could not be saved (${String(saved['state'])})`,
    }
  }
  const handoff = await task.handoff(
    'Complete any npm verification or OTP in Chrome. Vowen does not read or submit OTP codes.',
  )
  if (!browseHandoffContinued(handoff)) {
    return {
      state: 'challenge',
      verified: false,
      mutated: true,
      reason: 'npm verification handoff did not complete',
    }
  }
  await verifyNpmBrowseIdentity(task, expectedAccount)
  return { state: 'verified', verified: true, mutated: true, current: expected }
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
          : 'the Browse handoff did not complete the permission edit',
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
  getScriptLogger().log(
    `[authorized --drive] npm trusted-publisher permissions ${packageName} id=${plan.input.expected.id}: ${plan.previousPermissions.join(',')} -> ${plan.desiredPermissions.join(',')}`,
  )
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
