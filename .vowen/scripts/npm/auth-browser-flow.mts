import { openBrowseTask } from '../browser/browse/task.mts'
import type { BrowseTask } from '../browser/browse/task.mts'
import { createStateMachine } from '../state-machine.mts'
import { rememberVerifiedNpmBrowserSelection } from './browser/selection.mts'
import {
  browseHandoffContinued,
  verifyNpmBrowseIdentity,
} from '../registry/npm/npm-browse-identity.mts'
import { npmWhoami } from '../registry/npm/auth-identity.mts'
import {
  nativeNpmGrantUrl,
  openNativeNpmGrantUrl,
} from '../registry/npm/native-login.mts'

export type NpmAuthFlowState = 'idle' | 'succeeded' | 'failed'

export interface NpmAuthBrowserFlow {
  readonly stateMachine: ReturnType<typeof createStateMachine<NpmAuthFlowState>>
  finished: boolean
  succeeded: boolean
  child?: { kill: () => boolean } | undefined
  task?: BrowseTask | undefined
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
  const stateMachine = createStateMachine<NpmAuthFlowState>('idle', {
    idle: ['succeeded', 'failed'],
    succeeded: [],
    failed: [],
  })
  return {
    stateMachine,
    get finished() {
      return stateMachine.current() !== 'idle'
    },
    set finished(value: boolean) {
      if (value && stateMachine.current() === 'idle') {
        stateMachine.transition('failed')
      }
    },
    get succeeded() {
      return stateMachine.current() === 'succeeded'
    },
    set succeeded(value: boolean) {
      if (value) {
        stateMachine.transition('succeeded')
      }
    },
    onCleanupFailure,
    ...(options.onBrowserTaskFinished
      ? { onBrowserTaskFinished: options.onBrowserTaskFinished }
      : {}),
  }
}

async function closeNpmAuthTask(
  task: BrowseTask,
  flow: NpmAuthBrowserFlow,
): Promise<boolean> {
  try {
    await task.close()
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
  if (flow.stateMachine.current() !== 'idle') {
    return flow.finalizing ?? Promise.resolve()
  }
  flow.stateMachine.transition(code === 0 ? 'succeeded' : 'failed')
  flow.child = undefined
  flow.cancelWait?.()
  flow.cancelWait = undefined
  const close = async () => {
    const task = flow.task
    flow.task = undefined
    if (!task) return
    const closed = await closeNpmAuthTask(task, flow)
    if (closed) flow.onBrowserTaskFinished?.(flow.observedAccount)
  }
  if (flow.browserWork && !flow.browserWorkFinished) {
    flow.finalizing = Promise.resolve()
    void flow.browserWork.then(close, close).catch(() => undefined)
    return flow.finalizing
  }
  flow.finalizing = close()
  return flow.finalizing
}

function stopNpmAuthChild(flow: NpmAuthBrowserFlow): void {
  flow.child?.kill()
}

interface NpmAuthBrowserLogger {
  log: (message: string) => void
  warn: (message: string) => void
}

export async function openNpmAuthBrowser(config: {
  allowUnauthenticated?: boolean | undefined
  browserId?: string | undefined
  onBrowserTaskStarted?: (() => void) | undefined
  url: string
  flow: NpmAuthBrowserFlow
  taskName: string
  logger: NpmAuthBrowserLogger
  formatError: (error: unknown) => string
}): Promise<void> {
  const { flow, logger } = config
  try {
    const expectedAccount = await npmWhoami()
    if (!expectedAccount && !config.allowUnauthenticated) {
      throw new Error('The npm CLI account could not be verified.')
    }
    const target = nativeNpmGrantUrl(config.url)
    if (!target) {
      throw new Error('npm returned an invalid browser approval URL.')
    }
    const controller = new AbortController()
    flow.cancelWait = () => {
      controller.abort()
    }
    const task = await openNativeNpmGrantUrl(target.href, {
      ...(config.allowUnauthenticated ? { allowUnauthenticated: true } : {}),
      ...(config.browserId ? { browserId: config.browserId } : {}),
      signal: controller.signal,
      taskName: config.taskName,
    })
    flow.task = task
    config.onBrowserTaskStarted?.()
    flow.observedAccount = expectedAccount
  } catch (error) {
    flow.observedAccount = undefined
    if (!flow.succeeded) {
      if (flow.task) {
        logger.warn(
          `npm browser approval failed: ${config.formatError(error)}. Finish or close the open browser task; npm CLI polling continues.`,
        )
      } else {
        stopNpmAuthChild(flow)
        logger.warn(
          `npm browser approval could not start: ${config.formatError(error)}. The auth child was stopped.`,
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
  const task = await openBrowseTask({
    allowedOrigins: ['https://www.npmjs.com'],
    browserId,
    group: 'npm-account-selection',
    targetUrl: 'https://www.npmjs.com/',
  })
  try {
    const handoff = await task.handoff(
      `Sign in to npm as ${account} in the paired Chrome window so Vowen can verify this browser selection.`,
    )
    if (!browseHandoffContinued(handoff)) {
      throw new Error('The npm browser selection handoff did not continue.')
    }
    await verifyNpmBrowseIdentity(task, account)
  } finally {
    await task.close()
  }
  const saved = await rememberVerifiedNpmBrowserSelection({
    account,
    browserAccount: account,
    browserId,
    browserTaskFinished: true,
    browserTaskStarted: true,
    ...(options?.selectionPath ? { path: options.selectionPath } : {}),
    verified: true,
  })
  if (!saved) {
    throw new Error('The verified npm browser selection could not be saved.')
  }
}

export function redactNpmAuthOutput(text: string): string {
  return text.replace(
    /https?:\/\/(?:[a-z0-9.-]*npmjs\.com\/(?:auth|login)(?:\/cli\/[^\s?#]+)?[^\s]*|registry\.npmjs\.org\/-\/v1\/done\?authId=[^\s]+)/giu,
    '[redacted npm authentication grant]',
  )
}
