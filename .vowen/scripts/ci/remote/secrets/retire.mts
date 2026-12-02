import { parseArgs } from 'node:util'

import ciSecrets from '../../../github/ci/secrets.json' with { type: 'json' }
import { GITHUB_APP_CLIENT_ID_NAMES } from '../../../github/apps.mts'
import {
  readRemoteCiNames,
  runRemoteCiVariableCommand,
} from '../variables/migrate.mts'
import type { RemoteCiVariableRunner } from '../variables/migrate.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { getOriginRemoteUrl } from '../../../fs/path-to-repo.mts'
import { remoteCiSetupPlan } from '../setup.mts'
import {
  getScriptArgs,
  getScriptLogger,
} from '../../../process/script-output.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ScriptResult } from '../../../process/script-result.mts'

export function retireRemoteCiSecret(config: {
  repository: string
  name: string
  run?: RemoteCiVariableRunner | undefined
}): { name: string; status: 'absent' | 'retired' } {
  const { repository, name, run = runRemoteCiVariableCommand } = config
  const targetRepository = `github.com/${repository}`
  let stage = 'validate request'
  try {
    if (
      !repository.startsWith(`${ciSecrets.organization}/`) ||
      !/^[\w-]+\/[\w.-]+$/.test(repository) ||
      repository.endsWith('/.') ||
      repository.endsWith('/..') ||
      !GITHUB_APP_CLIENT_ID_NAMES.includes(name)
    ) {
      throw new Error('Invalid retirement request')
    }
    function listSecretNames(): string[] {
      const result = run({
        args: ['secret', 'list', '--repo', targetRepository, '--json', 'name'],
      })
      if (result.status !== 0) {
        throw new Error('GitHub command failed')
      }
      return readRemoteCiNames(result.stdout)
    }
    stage = 'read secret names'
    if (!listSecretNames().includes(name)) {
      return { name, status: 'absent' }
    }
    stage = 'remove secret'
    const removed = run({
      args: ['secret', 'delete', name, '--repo', targetRepository],
    })
    if (removed.status !== 0) {
      throw new Error('GitHub command failed')
    }
    stage = 'verify secret removal'
    if (listSecretNames().includes(name)) {
      throw new Error('Secret is still present')
    }
    return { name, status: 'retired' }
  } catch {
    throw Object.assign(
      new Error(
        `Remote CI secret retirement failed. Where: ${stage}. Saw an unsuccessful or invalid response; wanted verified secret removal. Fix: check repository access and retry.`,
      ),
      { code: 'ERR_REMOTE_CI_SECRET_RETIREMENT', stage },
    )
  }
}

export function remoteCiSecretRetirementPlan(
  argv: string[],
  origin: string | undefined,
) {
  const { positionals, values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: true,
    options: { repository: { type: 'string' } },
  })
  if (
    positionals.length !== 1 ||
    !GITHUB_APP_CLIENT_ID_NAMES.includes(positionals[0]!)
  ) {
    throw new Error(
      'Invalid remote CI secret retirement. Select one declared App client ID name.',
    )
  }
  const setupArgs =
    values.repository === undefined ? [] : ['--repository', values.repository]
  const setup = remoteCiSetupPlan(setupArgs, origin)
  return {
    __proto__: null,
    name: positionals[0]!,
    repository: setup.repository,
  }
}

export function main(
  options: {
    argv?: string[] | undefined
    origin?: (() => string | undefined) | undefined
    retire?: typeof retireRemoteCiSecret | undefined
  } = {},
): ScriptResult {
  const plan = remoteCiSecretRetirementPlan(
    getScriptArgs({ argv: options.argv }),
    (options.origin ?? (() => getOriginRemoteUrl(REPO_ROOT)))(),
  )
  const result = (options.retire ?? retireRemoteCiSecret)(plan)
  getScriptLogger().log(`${result.name}: ${result.status}`)
  return { exitCode: 0, data: result }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Retire a duplicate remote CI App client ID secret.',
  help: 'Usage: pnpm run ci:remote:secrets:retire NAME [--repository OWNER/REPO] [--json]\nRemoves one declared duplicate repository secret and verifies that it is absent. No credential values are printed.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
