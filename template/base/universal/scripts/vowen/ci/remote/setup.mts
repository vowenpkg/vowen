import {
  getOriginRemoteUrl,
  parseGitRemoteUrl,
} from '../../fs/path-to-repo.mts'
import { REPO_ROOT } from '../../paths.mts'
import { parseArgs } from 'node:util'
import ciSecrets from '../../github/ci/secrets.json' with { type: 'json' }
import {
  CI_SECRET_CREDENTIALS,
  CI_VARIABLE_VALUES,
} from '../../github/ci/catalog.mts'
import { openUrlInNewWindow } from '../../ai/browser/open-url.mts'
import { getScriptArgs, getScriptLogger } from '../../process/script-output.mts'
import { isMainModule } from '../../process/is-main-module.mts'
import { runMain } from '../../process/main/run.mts'
import type { ScriptMeta } from '../../process/main/run.mts'
import type { ScriptResult } from '../../process/script-result.mts'

export const SCRIPT_META: ScriptMeta = {
  describe: 'Show remote CI credential names and settings links.',
  help: 'Usage: pnpm run setup:ci:remote [--open secrets|variables] [--repository OWNER/REPO] [--json]\nLists declared credential names and purposes, then shows the selected repository settings links. It does not change GitHub settings. No credential values are printed.',
  json: 'result',
}

function explicitRepositoryIsInvalid(repository: string | undefined): boolean {
  if (repository === undefined) {
    return false
  }
  return (
    !repository.startsWith(`${ciSecrets.organization}/`) ||
    !/^[\w-]+\/[\w.-]+$/.test(repository) ||
    repository.endsWith('/.') ||
    repository.endsWith('/..')
  )
}

export function remoteCiSetupPlan(argv: string[], origin: string | undefined) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      open: { type: 'string' },
      repository: { type: 'string' },
    },
  })
  if (
    values.open !== undefined &&
    !['secrets', 'variables'].includes(values.open)
  ) {
    throw new Error(
      'Invalid remote CI setup section. Saw an unsupported --open value; use secrets or variables.',
    )
  }
  const allowed =
    origin &&
    ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].some(
      prefix => origin.startsWith(prefix),
    )
  const repository = allowed ? parseGitRemoteUrl(origin) : undefined
  if (!repository) {
    throw new Error(
      'Remote CI setup cannot resolve this repository. Origin must identify a GitHub repository. Configure origin and retry.',
    )
  }
  const originSlug = `${repository.owner}/${repository.repo}`
  const slug = values.repository ?? originSlug
  if (explicitRepositoryIsInvalid(values.repository)) {
    throw new Error(
      'Invalid remote CI repository. Select a repository in the declared organization.',
    )
  }
  const base = `https://github.com/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}/settings`
  const settings = {
    secrets: `${base}/secrets/actions`,
    variables: `${base}/variables/actions`,
  }
  const openUrl =
    values.open === 'secrets'
      ? settings.secrets
      : values.open === 'variables'
        ? settings.variables
        : undefined
  return {
    __proto__: null,
    status: 'manual-setup-required',
    repository: slug,
    declaredOrganization: ciSecrets.organization,
    inheritance:
      'Organization secrets are inherited when repository access is granted. Repository secrets with the same names override inherited secrets.',
    secrets: CI_SECRET_CREDENTIALS,
    variables: Object.entries(CI_VARIABLE_VALUES).map(([name, value]) => ({
      __proto__: null,
      name,
      value,
    })),
    settings,
    openUrl,
  }
}

export function main(
  options: {
    argv?: string[] | undefined
    openUrl?: ((url: string) => void) | undefined
    origin?: (() => string | undefined) | undefined
  } = {},
): ScriptResult {
  const plan = remoteCiSetupPlan(
    getScriptArgs({ argv: options.argv }),
    (options.origin ?? (() => getOriginRemoteUrl(REPO_ROOT)))(),
  )
  const logger = getScriptLogger()
  logger.log(`GitHub Actions repository: ${plan.repository}`)
  logger.log(plan.inheritance)
  for (const secret of plan.secrets) {
    logger.log(`${secret.name}: ${secret.purpose}`)
  }
  logger.log(`Secrets: ${plan.settings.secrets}`)
  logger.log(`Variables: ${plan.settings.variables}`)
  logger.log(
    'Review inherited inputs in repository settings. Add repository values only for intentional overrides or repository-specific inputs. Availability has not been verified.',
  )
  if (plan.openUrl) {
    ;(options.openUrl ?? openUrlInNewWindow)(plan.openUrl)
  }
  return { exitCode: 0, data: plan }
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
