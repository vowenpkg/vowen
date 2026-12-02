import { performance } from 'node:perf_hooks'
import type { AdminPushTransactionPorts } from './transaction/run.mts'

function measurePushOperation<T>(
  timings: Record<string, number>,
  name: string,
  operation: () => T,
): T {
  const started = performance.now()
  try {
    return operation()
  } finally {
    timings[name] = (timings[name] ?? 0) + performance.now() - started
  }
}

async function measureAsyncPushOperation<T>(
  timings: Record<string, number>,
  name: string,
  operation: () => Promise<T>,
): Promise<T> {
  const started = performance.now()
  try {
    return await operation()
  } finally {
    timings[name] = (timings[name] ?? 0) + performance.now() - started
  }
}

export function measureAdminPushPorts(
  ports: AdminPushTransactionPorts,
  timings: Record<string, number>,
): AdminPushTransactionPorts {
  return {
    ...ports,
    prepareRepository() {
      return measureAsyncPushOperation(timings, 'repository+ruleset-list', () =>
        ports.prepareRepository(),
      )
    },
    readRepository() {
      return measurePushOperation(timings, 'repository', () =>
        ports.readRepository(),
      )
    },
    verifyPullRequestProtection(repository) {
      return measureAsyncPushOperation(timings, 'ruleset', () =>
        ports.verifyPullRequestProtection(repository),
      )
    },
    readPreparationRemoteSha(destination, branch) {
      return measureAsyncPushOperation(timings, 'remote', () =>
        ports.readPreparationRemoteSha(destination, branch),
      )
    },
    readRemoteSha(destination, branch) {
      return measurePushOperation(timings, 'recovery-remote', () =>
        ports.readRemoteSha(destination, branch),
      )
    },
    verifyPushHead(tip) {
      return measurePushOperation(timings, 'snapshot', () =>
        ports.verifyPushHead(tip),
      )
    },
    patchProperties(properties) {
      return measurePushOperation(timings, 'properties', () =>
        ports.patchProperties(properties),
      )
    },
    push(config) {
      return measurePushOperation(timings, 'transfer', () => ports.push(config))
    },
  }
}
