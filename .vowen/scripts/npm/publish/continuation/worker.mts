import { npmIdentityFor } from '../../../registry/npm/auth-identity.mts'
import { logger } from '../../../registry/shared.mts'
import { finalizeNpmPublishWithRetry } from '../finalize-retry.mts'
import { readNpmPublishJournal, withNpmPublishLock } from '../journal.mts'
import {
  classifyNpmPublishRetryError,
  NpmPublishRetryError,
} from '../retry.mts'
import {
  assertNpmContinuationJournal,
  NPM_CONTINUATION_MAX_STARTS,
  readNpmContinuationState,
  writeNpmContinuationState,
} from './state.mts'

export async function verifyNpmContinuationIdentity(
  name: string,
  identity: typeof npmIdentityFor,
): Promise<boolean> {
  const report = await identity(name)
  if (report.read.kind === 'unreachable') {
    throw new NpmPublishRetryError('NPM_REGISTRY_UNAVAILABLE', {
      retryable: true,
    })
  }
  return report.ok
}

export async function runNpmPublishContinuation(config: {
  cwd: string
  id: string
  finalize?: typeof finalizeNpmPublishWithRetry | undefined
  identity?: typeof npmIdentityFor | undefined
  notify?: ((message: string) => void) | undefined
  lock?: typeof withNpmPublishLock | undefined
}): Promise<void> {
  if (!/^[a-f\d]{64}$/u.test(config.id))
    throw new Error('Invalid npm continuation ID.')
  let entered = false
  try {
    const saved = readNpmContinuationState(config.cwd, config.id)
    if (
      !saved ||
      saved.state === 'published' ||
      saved.state === 'authentication-required' ||
      saved.state === 'blocked'
    )
      return
  } catch {
    logger.fail(
      'Npm continuation state is unreadable. Inspect the saved stage before restarting the service.',
    )
    return
  }
  try {
    await (config.lock ?? withNpmPublishLock)(config.cwd, async () => {
      entered = true
      let state = readNpmContinuationState(config.cwd, config.id)
      if (!state || state.id !== config.id)
        throw new Error('Npm continuation is missing or its identity changed.')
      if (
        state.state === 'published' ||
        state.state === 'authentication-required' ||
        state.state === 'blocked'
      )
        return
      let journal
      try {
        journal = readNpmPublishJournal(config.cwd)
        assertNpmContinuationJournal(state, journal)
      } catch (error) {
        writeNpmContinuationState(config.cwd, {
          ...state,
          state: 'blocked',
          code: 'JOURNAL_IDENTITY_CHANGED',
        })
        throw error
      }
      if (journal.published) {
        writeNpmContinuationState(config.cwd, { ...state, state: 'published' })
        return
      }
      if (state.starts >= NPM_CONTINUATION_MAX_STARTS) {
        writeNpmContinuationState(config.cwd, {
          ...state,
          state: 'blocked',
          code: 'RETRY_EXHAUSTED',
        })
        return
      }
      state = { ...state, state: 'running', starts: state.starts + 1 }
      writeNpmContinuationState(config.cwd, state)
      try {
        const identity = config.identity ?? npmIdentityFor
        if (
          !journal.approved &&
          !(await verifyNpmContinuationIdentity(state.packageName, identity))
        ) {
          throw new NpmPublishRetryError('NPM_AUTH_REQUIRED', {
            retryable: false,
          })
        }
        const result = await (config.finalize ?? finalizeNpmPublishWithRetry)({
          cwd: config.cwd,
          repository: state.repository,
          packageName: state.packageName,
          runId: state.runId,
          expectedRunAttempt: state.runAttempt,
          deps: {
            ensureIdentity: async name =>
              verifyNpmContinuationIdentity(name, identity),
          },
        })
        if (result.kind !== 'published')
          throw new Error(
            'A bound npm stage unexpectedly returned a release reservation.',
          )
        assertNpmContinuationJournal(state, readNpmPublishJournal(config.cwd))
        writeNpmContinuationState(config.cwd, {
          ...state,
          state: 'published',
          code: undefined,
        })
      } catch (error) {
        const failure = classifyNpmPublishRetryError(error)
        if (failure.code === 'NPM_AUTH_REQUIRED') {
          writeNpmContinuationState(config.cwd, {
            ...state,
            state: 'authentication-required',
            starts: state.starts - 1,
            code: failure.code,
            notified: true,
          })
          if (!state.notified) {
            const message = `npm authentication is required for ${state.packageName}@${state.version}. Run pnpm run npm:auth, then pnpm run publish:npm in the same checkout to resume stage ${state.stageId}.`
            if (config.notify) config.notify(message)
            else logger.log(message)
          }
          return
        }
        const retry =
          failure.retryable && state.starts < NPM_CONTINUATION_MAX_STARTS
        writeNpmContinuationState(config.cwd, {
          ...state,
          state: retry ? 'pending' : 'blocked',
          code: failure.code,
        })
        if (retry) throw failure
        logger.fail(
          `Npm continuation stopped (${failure.code}) for ${state.packageName}@${state.version}. Inspect the saved journal and scan evidence before resuming.`,
        )
      }
    })
  } catch (error) {
    if (entered) throw error
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'NPM_PUBLISH_LOCK_BUSY'
    ) {
      throw new NpmPublishRetryError('NPM_PUBLISH_LOCK_BUSY', {
        retryable: true,
        cause: error,
      })
    }
    logger.fail(
      'Npm continuation could not acquire its publish lock. Where: saved stage checkout. Wanted exclusive journal access. Fix: inspect the publish lock, then run pnpm run publish:npm to resume the saved stage.',
    )
  }
}
