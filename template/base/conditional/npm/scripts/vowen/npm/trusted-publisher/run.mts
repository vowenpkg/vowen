import { parseArgs } from 'node:util'

import { getScriptArgs } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { withBrowserTask } from '../../browser/bridge.mts'
import type { BrowserTask } from '../../browser/bridge.mts'
import { assertNpmPublisherMatches, migrateNpmPublisher } from './migrate.mts'
import type { NpmPublisherBinding } from './migrate.mts'
import {
  parseTrustedPublisherBridgeResult,
  trustedPublisherBridgeBinding,
} from '../../registry/npm/settings/trusted-publisher/parse.mts'
import { PUBLISH_FIRST } from '../../registry/npm/settings/migrations.mts'

async function readPublisherBinding(
  task: BrowserTask,
  pkg: string,
  workflowFilenames: readonly string[],
): Promise<NpmPublisherBinding | undefined> {
  let result = await task.action('npm.trusted-publisher.read', {
    packageName: pkg,
  })
  if (result['state'] === 'challenge') {
    const outcome = await task.help(
      `Enter the npm one-time password for ${pkg}. Six digits submit and resume automatically.`,
    )
    if (outcome !== 'completed') {
      throw new Error(`npm trusted-publisher challenge ${outcome}`)
    }
    result = await task.action('npm.trusted-publisher.read', {
      packageName: pkg,
    })
  }
  const parsed = parseTrustedPublisherBridgeResult(result)
  const requested = new Set(workflowFilenames)
  const candidates = parsed.bindings.filter(
    candidate =>
      candidate.workflowFilename !== undefined &&
      requested.has(candidate.workflowFilename),
  )
  if (
    candidates.length !== parsed.bindings.length ||
    workflowFilenames.some(
      filename =>
        candidates.filter(candidate => candidate.workflowFilename === filename)
          .length > 1,
    )
  ) {
    throw new Error(
      'Trusted publisher rows are ambiguous; inspect settings before migrating',
    )
  }
  for (let i = 0, { length } = workflowFilenames; i < length; i += 1) {
    const binding = candidates.find(
      candidate => candidate.workflowFilename === workflowFilenames[i],
    )
    if (binding) {
      return binding
    }
  }
  return undefined
}

export async function main() {
  const { values } = parseArgs({
    args: getScriptArgs(),
    options: {
      apply: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      from: { type: 'string' },
      package: { type: 'string' },
      to: { type: 'string' },
    },
  })
  if (
    !values.package ||
    !values.from ||
    !values.to ||
    (values.apply && values['dry-run'])
  ) {
    throw new Error(
      'Specify --package, --from and --to; choose --apply or --dry-run',
    )
  }
  const pkg = values.package
  const data = await withBrowserTask(
    {
      targetUrl: `https://www.npmjs.com/package/${encodeURIComponent(pkg)}/access`,
      taskName: 'npm-trusted-publisher-migrate',
    },
    async task =>
      await migrateNpmPublisher(
        {
          apply: values.apply === true,
          environmentRenames: PUBLISH_FIRST.environments,
          from: values.from,
          to: values.to,
        },
        {
          read: async () =>
            await readPublisherBinding(task, pkg, [values.from!, values.to!]),
          save: async (binding, previous) => {
            assertNpmPublisherMatches(
              await readPublisherBinding(task, pkg, [values.from!, values.to!]),
              previous,
            )
            const desired = {
              allowNpmPublish: false,
              environmentName: binding.environmentName!,
              repositoryName: binding.repositoryName!,
              repositoryOwner: binding.repositoryOwner!,
              workflowFilename: binding.workflowFilename!,
            }
            const mutationInput = {
              desired,
              packageName: pkg,
              previous: trustedPublisherBridgeBinding(previous),
            }
            let result = await task.action(
              'npm.trusted-publisher.apply',
              mutationInput,
            )
            for (
              let challengePhase = 0;
              result['state'] === 'challenge' && challengePhase < 2;
              challengePhase += 1
            ) {
              const outcome = await task.help(
                `Enter the npm one-time password for ${pkg}. Six digits submit and resume automatically.`,
              )
              if (outcome !== 'completed') {
                throw new Error(`npm trusted-publisher challenge ${outcome}`)
              }
              const reread = await task.action('npm.trusted-publisher.read', {
                packageName: pkg,
              })
              if (reread['state'] === 'reconcile-required') {
                result = await task.action(
                  'npm.trusted-publisher.apply',
                  mutationInput,
                )
                continue
              }
              assertNpmPublisherMatches(
                parseTrustedPublisherBridgeResult(reread).bindings.find(
                  candidate =>
                    candidate.workflowFilename === binding.workflowFilename,
                ),
                binding,
              )
              result = { __proto__: null, state: 'verified', verified: true }
            }
            if (result['verified'] !== true) {
              throw new Error(
                'Trusted publisher browser save is unknown; inspect settings before retrying',
              )
            }
          },
        },
      ),
  )
  return { __proto__: null, data, exitCode: 0 }
}
const SCRIPT_META: ScriptMeta = {
  describe:
    'migrates an npm trusted publisher workflow through the signed-in browser',
  help: 'Usage: pnpm run npm:trust:migrate --package <name> --from <file.yml> --to <file.yml> [--apply] [--json]',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
