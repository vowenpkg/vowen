import { getScriptArgs } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import { parseCargoTrustedPublisherMigrationArgs } from '../../registry/trusted-publisher-migration-args.mts'
import {
  createGitHubConfig,
  deleteGitHubConfig,
  listGitHubConfigs,
} from '../../registry/cargo/trusted-publisher.mts'
import { resolveCratesToken } from '../../registry/cargo/placeholder.mts'
import { migrateCargoPublisher } from './migrate.mts'

export async function main() {
  const options = parseCargoTrustedPublisherMigrationArgs(getScriptArgs())
  const token = await resolveCratesToken()
  if (!token) {
    throw new Error(
      'Sign in to crates.io and configure a trusted-publishing token',
    )
  }
  const crate = options.name
  const data = await migrateCargoPublisher(
    {
      apply: options.apply,
      crate,
      from: options.from,
      to: options.to,
    },
    {
      create: async binding => {
        await createGitHubConfig(
          crate,
          {
            environment: binding.environment ?? undefined,
            repositoryName: binding.repository_name,
            repositoryOwner: binding.repository_owner,
            workflowFilename: binding.workflow_filename,
          },
          token,
        )
      },
      list: () => listGitHubConfigs(crate, token),
      remove: id => deleteGitHubConfig(id, token),
    },
  )
  return { __proto__: null, data, exitCode: 0 }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'migrates a Cargo trusted publisher workflow without removing unverified bindings',
  help: 'Usage: pnpm run cargo:trust:migrate --crate <name> --from <file.yml> --to <file.yml> [--apply] [--json]',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(main, SCRIPT_META)
}
