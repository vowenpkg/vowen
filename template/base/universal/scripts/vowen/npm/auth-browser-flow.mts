import { startBrowserTask } from '../ai/browser/bridge.mts'
import type { BrowserTask } from '../ai/browser/bridge.mts'
import { rememberVerifiedNpmBrowserSelection } from './browser/selection.mts'
import {
  NPM_OTP_POLL_INTERVAL_MS,
  NPM_OTP_POLL_TIMEOUT_MS,
} from '../registry/npm/native-login.mts'

export interface NpmAuthBrowserFlow {
  finished: boolean
  succeeded: boolean
  child?: { kill: () => boolean } | undefined
  task?: BrowserTask | undefined
  browserWork?: Promise<void> | undefined
  browserWorkFinished?: boolean | undefined
  observedAccount?: string | undefined
  cancelWait?: (() => void) | undefined
  finalizing?: Promise<void> | undefined
  onCleanupFailure: () => void
  onBrowserTaskFinished?: ((account: string | undefined) => void) | undefined
}

export function createNpmAuthBrowserFlow(
  onCleanupFailure: () => void,
  options: {
    onBrowserTaskFinished?: ((account: string | undefined) => void) | undefined
  } = {},
): NpmAuthBrowserFlow {
  const { onBrowserTaskFinished } = options
  return {
    finished: false,
    succeeded: false,
    onCleanupFailure,
    ...(onBrowserTaskFinished ? { onBrowserTaskFinished } : {}),
  }
}

async function retainNpmAuthTask(
  task: BrowserTask,
  flow: NpmAuthBrowserFlow,
): Promise<boolean> {
  try {
    await task.cleanup({ preserveTab: true })
    return true
  } catch {
    flow.onCleanupFailure()
    return false
  }
}

export function finishNpmAuthBrowser(
  flow: NpmAuthBrowserFlow,
  code: number,
): Promise<void> {
  if (flow.finished) {
    return flow.finalizing ?? Promise.resolve()
  }
  flow.finished = true
  flow.succeeded = code === 0
  flow.child = undefined
  flow.cancelWait?.()
  flow.cancelWait = undefined
  const browserWork = flow.browserWork
  const task = flow.task
  flow.task = undefined
  if (browserWork && !flow.browserWorkFinished) {
    flow.finalizing = Promise.resolve()
    const cleanupTask = async () => {
      if (task) {
        const cleanupConfirmed = await retainNpmAuthTask(task, flow)
        if (cleanupConfirmed) {
          flow.onBrowserTaskFinished?.(flow.observedAccount)
        }
      }
    }
    void browserWork.then(cleanupTask, cleanupTask).catch(() => undefined)
    return flow.finalizing
  }
  flow.finalizing = task
    ? retainNpmAuthTask(task, flow).then(cleanupConfirmed => {
        if (cleanupConfirmed) {
          flow.onBrowserTaskFinished?.(flow.observedAccount)
        }
      })
    : Promise.resolve()
  return flow.finalizing
}

function waitForNpmAuthPoll(
  flow: NpmAuthBrowserFlow,
  timeoutMs: number,
): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(finish, timeoutMs)
    function finish() {
      clearTimeout(timer)
      if (flow.cancelWait === finish) {
        flow.cancelWait = undefined
      }
      resolve()
    }
    flow.cancelWait = finish
  })
}

interface NpmAuthBrowserLogger {
  log: (message: string) => void
  warn: (message: string) => void
}

function stopNpmAuthChild(flow: NpmAuthBrowserFlow): void {
  flow.child?.kill()
}

async function advanceNpmAuthChallenge(
  task: BrowserTask,
  flow: NpmAuthBrowserFlow,
  logger: NpmAuthBrowserLogger,
): Promise<void> {
  let advanced = await advanceNpmAuthBrowserStep(task, flow)
  if (flow.finished) {
    return
  }
  logger.log(
    'Opened an npm CLI grant in the Agent Window. The tab stays open when the command finishes.',
  )
  let challengeCount = 0
  let otpDeadline: number | undefined
  while (advanced['challenge']) {
    if (flow.finished) {
      return
    }
    if (advanced['challenge'] === 'otp') {
      const result = await pollNpmOtpChallenge(task, flow, logger, otpDeadline)
      otpDeadline = result.deadline
      if (!result.advanced) {
        return
      }
      advanced = result.advanced
      continue
    }
    otpDeadline = undefined
    const next = await completeNpmAttendedChallenge(
      task,
      flow,
      logger,
      advanced,
      challengeCount,
    )
    if (!next) {
      return
    }
    challengeCount += 1
    advanced = next
  }
  if (flow.finished) {
    return
  }
  const final = await advanceNpmAuthBrowserStep(task, flow)
  if (typeof final['principal'] !== 'string') {
    flow.observedAccount = undefined
  }
  if (!flow.finished) {
    await task.observe()
  }
}

async function pollNpmOtpChallenge(
  task: BrowserTask,
  flow: NpmAuthBrowserFlow,
  logger: NpmAuthBrowserLogger,
  deadline: number | undefined,
): Promise<{
  advanced?: Record<string, unknown> | undefined
  deadline?: number | undefined
}> {
  const otpDeadline = deadline ?? Date.now() + NPM_OTP_POLL_TIMEOUT_MS
  if (Date.now() >= otpDeadline) {
    logger.warn(
      'npm login OTP timed out after ten minutes. The attended tab remains open.',
    )
    stopNpmAuthChild(flow)
    return { deadline: otpDeadline }
  }
  if (deadline === undefined) {
    logger.log(
      'Complete the npm one-time code in the attended browser. Select the 1Password autofill suggestion and submit it yourself; the code is never read or entered by automation.',
    )
  }
  await waitForNpmAuthPoll(
    flow,
    Math.min(NPM_OTP_POLL_INTERVAL_MS, Math.max(0, otpDeadline - Date.now())),
  )
  if (flow.finished) {
    return { deadline: otpDeadline }
  }
  return {
    advanced: await advanceNpmAuthBrowserStep(task, flow),
    deadline: otpDeadline,
  }
}

async function completeNpmAttendedChallenge(
  task: BrowserTask,
  flow: NpmAuthBrowserFlow,
  logger: NpmAuthBrowserLogger,
  advanced: Record<string, unknown>,
  challengeCount: number,
): Promise<Record<string, unknown> | undefined> {
  if (challengeCount >= 3) {
    logger.warn(
      'npm login reached the challenge limit. The attended tab remains open.',
    )
    stopNpmAuthChild(flow)
    return undefined
  }
  const { outcome } = await task.help(
    `Complete the npm ${String(advanced['challenge'])} challenge in this Agent Window. OTP stays focused and is never read by automation.`,
  )
  if (flow.finished) {
    return undefined
  }
  if (outcome === 'cancelled' || outcome === 'timed_out') {
    logger.warn(
      outcome === 'cancelled'
        ? 'npm login was cancelled. The attended tab remains open.'
        : 'npm login challenge timed out. The attended tab remains open.',
    )
    stopNpmAuthChild(flow)
    return undefined
  }
  return advanceNpmAuthBrowserStep(task, flow)
}

async function advanceNpmAuthBrowserStep(
  task: BrowserTask,
  flow: NpmAuthBrowserFlow,
): Promise<Record<string, unknown>> {
  const result = await task.action('npm.advance-auth', { account: '', org: '' })
  if (typeof result['principal'] === 'string') {
    flow.observedAccount = result['principal']
  }
  return result
}

export async function openNpmAuthBrowser(config: {
  browserId?: string | undefined
  onBrowserTaskStarted?: (() => void) | undefined
  url: string
  flow: NpmAuthBrowserFlow
  taskName: string
  logger: NpmAuthBrowserLogger
  formatError: (error: unknown) => string
}): Promise<void> {
  const { flow, logger } = config
  let taskStarted = false
  try {
    const task = await startBrowserTask({
      authCommand: 'npm:auth login',
      ...(config.browserId ? { browserId: config.browserId } : {}),
      targetUrl: config.url,
      taskName: config.taskName,
    })
    taskStarted = true
    config.onBrowserTaskStarted?.()
    if (flow.finished) {
      await retainNpmAuthTask(task, flow)
      return
    }
    flow.task = task
    await advanceNpmAuthChallenge(task, flow, logger)
  } catch (error) {
    flow.observedAccount = undefined
    if (!flow.succeeded) {
      if (taskStarted) {
        logger.warn(
          `npm browser bridge failed: ${config.formatError(error)}. Complete the open grant; CLI polling continues.`,
        )
      } else {
        stopNpmAuthChild(flow)
        logger.warn(
          `npm browser selection failed: ${config.formatError(error)}. The auth child was stopped.`,
        )
      }
    }
  }
}

export async function verifyExplicitNpmBrowserSelection(
  browserId: string,
  account: string,
  options?: { selectionPath?: string | undefined } | undefined,
): Promise<void> {
  const opts = { __proto__: null, ...options } as typeof options
  const task = await startBrowserTask({
    authCommand: 'npm:auth login',
    browserId,
    targetUrl: 'https://www.npmjs.com/',
    taskName: 'npm-account-selection-verification',
  })
  let observedAccount: string | undefined
  let verificationError: unknown
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const result = await task.action('npm.advance-auth', {
        account,
        org: '',
      })
      if (typeof result['principal'] === 'string') {
        observedAccount = result['principal']
        break
      }
      if (result['state'] !== 'preparing') {
        break
      }
    }
    if (observedAccount !== account) {
      throw new Error(
        `Selected npm browser identity could not be verified. Where: npm browser selection. Saw ${observedAccount ?? 'no account'}; wanted ${account}. Fix: sign in to the selected browser as the authenticated npm account and retry.`,
      )
    }
  } catch (error) {
    verificationError = error
  }
  try {
    await task.cleanup()
  } catch (error) {
    if (verificationError === undefined) {
      verificationError = error
    }
  }
  if (verificationError !== undefined) {
    throw verificationError
  }
  const saved = await rememberVerifiedNpmBrowserSelection({
    browserId,
    account,
    verified: true,
    browserTaskStarted: true,
    browserTaskFinished: true,
    browserAccount: observedAccount,
    ...(opts?.selectionPath ? { path: opts.selectionPath } : {}),
  })
  if (!saved) {
    throw new Error(
      'npm browser selection was not saved. Where: npm browser selection. Saw a verified browser identity; wanted a persisted browser binding. Fix: check browser bridge runtime storage and retry.',
    )
  }
}
