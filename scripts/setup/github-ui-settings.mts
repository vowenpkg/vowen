import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { applyGithubUiSettings } from '../../.vowen/scripts/lint-github-settings/ui.mts'

export {
  applyGithubUiSettings,
  connectionArgs,
  findNearbySaveRef,
  findSnapshotRef,
  repoSettingsUrl,
} from '../../.vowen/scripts/lint-github-settings/ui.mts'
export type {
  CommandRunner,
  RepoUiResult,
  UiSettingsOptions,
} from '../../.vowen/scripts/lint-github-settings/ui.mts'

export function main(argv = process.argv.slice(2)): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      cdp: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
      'max-prs': { type: 'string', default: '5' },
      profile: { type: 'string' },
      repos: { type: 'string' },
    },
  })
  if (values.help || !values.repos) {
    console.log(
      'Usage: node scripts/setup/github-ui-settings.mts --repos owner/repo[,owner/repo2] [--max-prs 5] [--profile Default | --cdp http://127.0.0.1:9222] [--dry-run]',
    )
    return values.help ? 0 : 2
  }
  const repos = values.repos
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean)
  const maxPrs = Number.parseInt(values['max-prs'], 10)
  let exitCode = 0
  for (const repo of repos) {
    const result = applyGithubUiSettings(repo, {
      cdp: values.cdp,
      dryRun: values['dry-run'],
      maxPrs,
      profile: values.profile,
    })
    console.log(JSON.stringify(result))
    if (result.status === 'manual' || result.status === 'auth-required') {
      exitCode = 1
    }
  }
  return exitCode
}

if (
  process.argv[1] &&
  path.basename(process.argv[1]) === 'github-ui-settings.mts' &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  process.exitCode = main()
}
