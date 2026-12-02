import { requestGithubDispatchApi } from '../github-dispatch.mts'

export interface NpmRunCancellation {
  repository: string
  runId: number
  dryRun: boolean
  request?: typeof requestGithubDispatchApi | undefined
}

export async function cancelNpmRun(
  config: NpmRunCancellation,
): Promise<string> {
  if (
    !/^[a-z\d-]+\/[a-z\d_.-]+$/iu.test(config.repository) ||
    !Number.isSafeInteger(config.runId) ||
    config.runId < 1
  ) {
    throw new Error(
      'Cancellation target requires a repository and positive run ID.',
    )
  }

  const target = `${config.repository} run ${config.runId}`
  if (config.dryRun) {
    return `[dry-run] Cancel ${target}.`
  }

  await (config.request ?? requestGithubDispatchApi)(
    `repos/${config.repository}/actions/runs/${config.runId}/cancel`,
    { method: 'POST', timeoutMs: 60_000 },
  )
  return `Cancellation requested for ${target}.`
}
