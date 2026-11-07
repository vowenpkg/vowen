import { assertAllowedBrowserTarget } from '../bridge/policy.mts'
import { startBrowserTask, submitBoundOtpOrAttend } from '../bridge.mts'
import type { BrowserTask } from '../bridge.mts'
import type {
  BrowserAuthCommand,
  BrowserBridgeAction,
} from '../bridge/protocol.mts'
import type { BrowserHelpOutcome } from '../bridge/protocol.mts'

export type BrowserAuthStep =
  | 'account'
  | 'consent'
  | 'continue'
  | 'device-code'
  | 'preflight'
  | 'verify'

export type BrowserAuthChallenge =
  | 'ambiguity'
  | 'captcha'
  | 'otp'
  | 'password'
  | 'passkey'
  | 'permission-delta'
  | 'sso'
  | 'touch-id'

export interface BrowserAuthProgress {
  readonly account?: string | undefined
  readonly challenge?: BrowserAuthChallenge | undefined
  readonly organization?: string | undefined
  readonly provider: string
  readonly sessionId?: string | undefined
  readonly step: BrowserAuthStep
  readonly status: 'completed' | 'running' | 'waiting'
}

export interface BrowserAuthReceipt {
  readonly account?: string | undefined
  readonly completedAt?: number | undefined
  readonly organization?: string | undefined
  readonly provider: string
  readonly sessionId?: string | undefined
  readonly startedAt: number
  readonly status: 'cancelled' | 'completed' | 'failed' | 'paused'
  readonly steps: readonly BrowserAuthStep[]
}

export interface BrowserAuthTransition {
  readonly action: BrowserBridgeAction
  readonly input: Record<string, unknown>
  readonly step: BrowserAuthStep
}

export interface BrowserAuthDriverConfig {
  readonly account?: string | undefined
  readonly authCommand: BrowserAuthCommand
  readonly organization?: string | undefined
  readonly onProgress?: ((progress: BrowserAuthProgress) => void) | undefined
  readonly maxTransitionAttempts?: number | undefined
  readonly transitionDelayMs?: number | undefined
  readonly handleCredentialChallenge?:
    | ((task: BrowserTask, challenge: 'otp' | 'password') => Promise<boolean>)
    | undefined
  readonly helpText?: ((challenge: BrowserAuthChallenge) => string) | undefined
  readonly provider: string
  readonly signal?: AbortSignal | undefined
  readonly startTask?: typeof startBrowserTask | undefined
  readonly targetUrl: string
  readonly taskName: string
  readonly transitions: readonly BrowserAuthTransition[]
  readonly verify: (
    task: BrowserTask,
  ) => Promise<boolean | Record<string, unknown>>
}

export interface BrowserAuthDriverResult {
  readonly receipt: BrowserAuthReceipt
  readonly verification?: Record<string, unknown> | undefined
}

function challengeForResult(
  result: Record<string, unknown>,
): BrowserAuthChallenge | undefined {
  const challenge = result['challenge']
  return [
    'ambiguity',
    'captcha',
    'otp',
    'password',
    'passkey',
    'permission-delta',
    'sso',
    'touch-id',
  ].includes(challenge as BrowserAuthChallenge)
    ? (challenge as BrowserAuthChallenge)
    : undefined
}

export function authHelpText(challenge: BrowserAuthChallenge): string {
  if (challenge === 'otp') {
    return 'Enter the one-time code in the task window. The code is never read by the automation.'
  }
  if (challenge === 'password') {
    return 'Use the saved login in the task window. Password values are never included in browser observations.'
  }
  if (challenge === 'ambiguity') {
    return 'Select the expected account or organization in the task window.'
  }
  if (challenge === 'permission-delta') {
    return 'Review the changed permissions in the task window and continue only if they are expected.'
  }
  return `Complete the ${challenge} challenge in the task window.`
}

function progressEvent(
  config: BrowserAuthDriverConfig,
  progress: Omit<BrowserAuthProgress, 'provider'>,
): void {
  config.onProgress?.({ provider: config.provider, ...progress })
}

function receiptStatus(
  outcome: BrowserHelpOutcome,
): BrowserAuthReceipt['status'] {
  return outcome === 'cancelled' ? 'cancelled' : 'paused'
}

async function handleChallenge(
  task: BrowserTask,
  challenge: BrowserAuthChallenge,
  config: BrowserAuthDriverConfig,
): Promise<boolean> {
  if (challenge === 'otp' && !config.handleCredentialChallenge) {
    await submitBoundOtpOrAttend(task)
    return true
  }
  if (challenge !== 'otp' && challenge !== 'password') {
    return false
  }
  return (await config.handleCredentialChallenge?.(task, challenge)) === true
}

async function runTransitions(
  config: BrowserAuthDriverConfig,
  task: BrowserTask,
  steps: BrowserAuthStep[],
): Promise<BrowserAuthReceipt['status']> {
  if (config.transitions.length === 0) {
    return 'failed'
  }
  const maxAttempts = config.maxTransitionAttempts ?? config.transitions.length
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (attempt > 0 && config.transitionDelayMs) {
      await new Promise(resolve =>
        setTimeout(resolve, Math.min(config.transitionDelayMs!, 5000)),
      )
    }
    const transition = config.transitions[attempt % config.transitions.length]!
    if (config.signal?.aborted) {
      return 'cancelled'
    }
    steps.push(transition.step)
    progressEvent(config, {
      account: config.account,
      organization: config.organization,
      sessionId: task.sessionId,
      status: 'running',
      step: transition.step,
    })
    const result = await task.action(transition.action, transition.input)
    const challenge = challengeForResult(result)
    if (!challenge) {
      continue
    }
    if (await handleChallenge(task, challenge, config)) {
      continue
    }
    progressEvent(config, {
      account: config.account,
      challenge,
      organization: config.organization,
      sessionId: task.sessionId,
      status: 'waiting',
      step: transition.step,
    })
    const help = await task.help((config.helpText ?? authHelpText)(challenge))
    if (help.outcome !== 'completed') {
      return receiptStatus(help.outcome)
    }
  }
  return 'failed'
}

async function verifyBrowserAuth(
  config: BrowserAuthDriverConfig,
  task: BrowserTask,
  steps: BrowserAuthStep[],
): Promise<Record<string, unknown> | undefined> {
  steps.push('verify')
  progressEvent(config, {
    account: config.account,
    organization: config.organization,
    sessionId: task.sessionId,
    status: 'running',
    step: 'verify',
  })
  const result = await config.verify(task)
  if (result === false) {
    throw new Error('Browser authentication verification failed')
  }
  return result === true ? undefined : result
}

function authReceipt(
  config: BrowserAuthDriverConfig,
  startedAt: number,
  status: BrowserAuthReceipt['status'],
  steps: readonly BrowserAuthStep[],
  task: BrowserTask | undefined,
): BrowserAuthReceipt {
  return {
    ...(config.account ? { account: config.account } : {}),
    ...(status === 'completed' ? { completedAt: Date.now() } : {}),
    ...(config.organization ? { organization: config.organization } : {}),
    provider: config.provider,
    ...(task ? { sessionId: task.sessionId } : {}),
    startedAt,
    status,
    steps,
  }
}

function emitAuthCompletion(
  config: BrowserAuthDriverConfig,
  status: BrowserAuthReceipt['status'],
  task: BrowserTask | undefined,
): void {
  progressEvent(config, {
    account: config.account,
    organization: config.organization,
    ...(task ? { sessionId: task.sessionId } : {}),
    status: status === 'completed' ? 'completed' : 'waiting',
    step: status === 'completed' ? 'verify' : 'preflight',
  })
}

export async function runBrowserAuth(
  config: BrowserAuthDriverConfig,
): Promise<BrowserAuthDriverResult> {
  assertAllowedBrowserTarget(config.targetUrl)
  const startedAt = Date.now()
  const steps: BrowserAuthStep[] = []
  let task: BrowserTask | undefined
  let verification: Record<string, unknown> | undefined
  let status: BrowserAuthReceipt['status'] = 'failed'
  progressEvent(config, { status: 'running', step: 'preflight' })
  try {
    task = await (config.startTask ?? startBrowserTask)({
      authCommand: config.authCommand,
      targetUrl: config.targetUrl,
      taskName: config.taskName,
    })
    progressEvent(config, {
      sessionId: task.sessionId,
      status: 'running',
      step: 'preflight',
    })
    status = await runTransitions(config, task, steps)
    if (status === 'failed' && !config.signal?.aborted) {
      verification = await verifyBrowserAuth(config, task, steps)
      status = 'completed'
    }
    if (config.signal?.aborted) {
      status = 'cancelled'
    }
  } catch (error) {
    status = config.signal?.aborted ? 'cancelled' : 'failed'
    throw error
  } finally {
    if (task) {
      await task.cleanup()
    }
  }
  const receipt = authReceipt(config, startedAt, status, steps, task)
  emitAuthCompletion(config, status, task)
  return { receipt, ...(verification ? { verification } : {}) }
}
