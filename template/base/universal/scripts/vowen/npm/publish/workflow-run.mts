import { isPlainObject } from '@fleet/lib-stable/objects/predicates'

import type { runCapture } from '../../registry/shared.mts'

export type NpmWorkflowRunRetry = (
  config: { cwd: string; runId: number; title: string },
  run: Record<string, unknown>,
) => boolean | Promise<boolean>

export async function watchNpmWorkflowRun(config: {
  capture: typeof runCapture
  cwd: string
  retryCompletedRun?: NpmWorkflowRunRetry | undefined
  runId: number
  title: string
  wait: (ms: number) => Promise<void>
}): Promise<{ runId: number; headSha: string }> {
  for (let attempt = 0; attempt < 720; attempt += 1) {
    const view = await config.capture(
      'gh',
      [
        'run',
        'view',
        String(config.runId),
        '--json',
        'databaseId,name,event,status,conclusion,headSha',
      ],
      config.cwd,
    )
    if (view.code === 0) {
      const run: unknown = JSON.parse(view.stdout)
      if (
        !isPlainObject(run) ||
        run['databaseId'] !== config.runId ||
        run['name'] !== config.title ||
        run['event'] !== 'workflow_dispatch'
      ) {
        throw new Error('npm workflow run identity does not match its journal.')
      }
      if (run['status'] === 'completed') {
        const headSha = run['headSha']
        if (
          config.retryCompletedRun &&
          (await config.retryCompletedRun(
            { cwd: config.cwd, runId: config.runId, title: config.title },
            run,
          ))
        ) {
          continue
        }
        if (
          run['conclusion'] !== 'success' ||
          typeof headSha !== 'string' ||
          !/^[a-f\d]{40}$/iu.test(headSha)
        ) {
          throw new Error(
            `npm workflow ${config.runId} did not complete successfully. Fix the failure, rerun this same Actions run in GitHub, then resume pnpm run publish:npm. Keep the existing publish journal and stage.`,
          )
        }
        return { headSha, runId: config.runId }
      }
    }
    await config.wait(5000)
  }
  throw new Error(`Timed out waiting for npm workflow ${config.runId}.`)
}
