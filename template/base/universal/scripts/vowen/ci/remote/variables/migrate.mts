import { parseArgs } from 'node:util'

import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { parseJsonStrict } from '@fleet/lib-stable/json/parse'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import ciSecrets from '../../../github/ci/secrets.json' with { type: 'json' }
import {
  CI_SECRET_CREDENTIALS,
  CI_SECRET_NAMES,
} from '../../../github/ci/catalog.mts'
import { getOriginRemoteUrl } from '../../../fs/path-to-repo.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { remoteCiSetupPlan } from '../setup.mts'
import {
  getScriptArgs,
  getScriptLogger,
} from '../../../process/script-output.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import type { ScriptMeta } from '../../../process/main/run.mts'
import type { ScriptResult } from '../../../process/script-result.mts'

const MAX_RESPONSE_BYTES = 1024 ** 2

export interface RemoteCiVariableCommand {
  args: readonly string[]
  input?: string | undefined
}

export type RemoteCiVariableRunner = (command: RemoteCiVariableCommand) => {
  status: number | null
  stdout: string
}

export function remoteCiVariableMigrationPlan(
  argv: string[],
  origin: string | undefined,
) {
  const { positionals, values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: true,
    options: {
      repository: { type: 'string' },
      source: { type: 'string' },
      'source-repository': { type: 'string' },
    },
  })
  const name = positionals[0]
  const source = values.source ?? 'repository'
  if (
    positionals.length !== 1 ||
    !CI_SECRET_CREDENTIALS.some(secret => secret.name === name) ||
    !['repository', 'organization'].includes(source) ||
    (values['source-repository'] !== undefined && source !== 'repository')
  ) {
    throw new Error(
      'Invalid remote CI variable migration. Select one declared credential name and a valid source.',
    )
  }
  const setupArgs =
    values.repository === undefined ? [] : ['--repository', values.repository]
  const setup = remoteCiSetupPlan(setupArgs, origin)
  return {
    __proto__: null,
    name: name!,
    repository: setup.repository,
    ...(source === 'organization' ? { source: 'organization' as const } : {}),
    ...(values['source-repository'] === undefined
      ? {}
      : { sourceRepository: values['source-repository'] }),
  }
}

export function runRemoteCiVariableCommand(command: RemoteCiVariableCommand) {
  const result = spawnSync('gh', command.args, {
    input: command.input,
    maxBuffer: MAX_RESPONSE_BYTES,
    shell: false,
    stdio: 'pipe',
    stdioString: true,
    timeout: 30 * MILLISECONDS_PER_SECOND,
  })
  return { __proto__: null, status: result.status, stdout: result.stdout }
}

export function readRemoteCiNames(stdout: string): string[] {
  const rows = parseJsonStrict(stdout)
  if (!Array.isArray(rows)) {
    throw new Error('Invalid metadata collection')
  }
  return rows.map((row: unknown) => {
    if (
      row === null ||
      typeof row !== 'object' ||
      !('name' in row) ||
      typeof row.name !== 'string'
    ) {
      throw new Error('Invalid metadata entry')
    }
    return row.name
  })
}

function readRemoteCiVariableValue(stdout: string, name: string): string {
  const document = parseJsonStrict(stdout)
  if (
    document === null ||
    typeof document !== 'object' ||
    !('name' in document) ||
    document.name !== name ||
    !('value' in document) ||
    typeof document.value !== 'string' ||
    document.value.length === 0
  ) {
    throw new Error('Invalid variable value')
  }
  return document.value
}

function validateRemoteCiMigrationRequest(config: {
  repository: string
  name: string
  source: string
  sourceRepository?: string | undefined
}) {
  const { repository, name, source, sourceRepository } = config
  if (
    !/^[\w-]+\/[\w.-]+$/.test(repository) ||
    repository.endsWith('/.') ||
    repository.endsWith('/..') ||
    (sourceRepository !== undefined &&
      (!sourceRepository.startsWith(`${ciSecrets.organization}/`) ||
        !/^[\w-]+\/[\w.-]+$/.test(sourceRepository) ||
        sourceRepository.endsWith('/.') ||
        sourceRepository.endsWith('/..') ||
        source !== 'repository')) ||
    !['repository', 'organization'].includes(source) ||
    !CI_SECRET_NAMES.includes(name)
  ) {
    throw new Error('Invalid migration request')
  }
}

function finishRepositoryVariableMigration(config: {
  execute: (args: string[]) => string
  listNames: (
    kind: 'secret' | 'variable',
    repository?: string | undefined,
  ) => string[]
  name: string
  repository: string
  retained: boolean
  setStage: (stage: string) => void
  sourceRepository?: string | undefined
  targetRepository: string
  variableRepository: string
}): {
  name: string
  status: 'retained' | 'migrated' | 'copied'
  sourceVariableRetained?: boolean | undefined
} {
  const {
    execute,
    listNames,
    name,
    repository,
    retained,
    setStage,
    sourceRepository,
    targetRepository,
    variableRepository,
  } = config
  const targetHasVariable =
    variableRepository === repository
      ? true
      : listNames('variable').includes(name)
  if (targetHasVariable) {
    setStage('remove target variable')
    execute(['variable', 'delete', name, '--repo', targetRepository])
    setStage('verify target variable removal')
    if (listNames('variable').includes(name)) {
      throw new Error('Variable is still present')
    }
  }
  if (sourceRepository !== undefined && sourceRepository !== repository) {
    return { name, status: 'copied', sourceVariableRetained: true }
  }
  return { name, status: retained ? 'retained' : 'migrated' }
}

export function migrateRemoteCiVariable(config: {
  repository: string
  name: string
  source?: 'repository' | 'organization' | undefined
  sourceRepository?: string | undefined
  run?: RemoteCiVariableRunner | undefined
}): {
  name: string
  status: 'absent' | 'retained' | 'migrated' | 'copied'
  organizationVariableRetained?: boolean | undefined
  sourceVariableRetained?: boolean | undefined
} {
  const {
    repository,
    name,
    source = 'repository',
    sourceRepository,
    run = runRemoteCiVariableCommand,
  } = config
  const targetRepository = `github.com/${repository}`
  const variableRepository = sourceRepository ?? repository
  let stage = 'validate request'
  try {
    validateRemoteCiMigrationRequest({
      repository,
      name,
      source,
      sourceRepository,
    })
    function execute(args: string[], input?: string | undefined): string {
      const result = run({ args, ...(input === undefined ? {} : { input }) })
      if (result.status !== 0) {
        throw new Error('GitHub command failed')
      }
      return result.stdout
    }
    function listNames(
      kind: 'secret' | 'variable',
      selectedRepository = repository,
    ): string[] {
      return readRemoteCiNames(
        execute([
          kind,
          'list',
          '--repo',
          `github.com/${selectedRepository}`,
          '--json',
          'name',
        ]),
      )
    }
    function readOrganization(kind: 'secrets' | 'variables', query: string) {
      return execute([
        'api',
        '--hostname',
        'github.com',
        '--paginate',
        `repos/${repository}/actions/organization-${kind}?per_page=100`,
        '--jq',
        query,
      ])
    }
    function listOrganizationNames(kind: 'secrets' | 'variables') {
      return readOrganization(kind, `.${kind} | map({name}) | tojson`)
        .trim()
        .split(/\r?\n/)
        .flatMap(readRemoteCiNames)
    }
    stage = 'read variable names'
    const variableNames =
      source === 'organization'
        ? listOrganizationNames('variables')
        : listNames('variable', variableRepository)
    if (!variableNames.includes(name)) {
      return { name, status: 'absent' }
    }
    stage = 'read secret names'
    const retained = listNames('secret').includes(name)
    if (source === 'organization') {
      stage = 'read inherited secret names'
      if (retained || listOrganizationNames('secrets').includes(name)) {
        return { name, status: 'retained', organizationVariableRetained: true }
      }
    }
    if (!retained) {
      stage = 'read variable'
      const value = readRemoteCiVariableValue(
        source === 'organization'
          ? readOrganization(
              'variables',
              `.variables[] | select(.name == "${name}") | {name, value} | tojson`,
            )
          : execute([
              'api',
              '--hostname',
              'github.com',
              `repos/${variableRepository}/actions/variables/${name}`,
            ]),
        name,
      )
      stage = 'store secret'
      execute(['secret', 'set', name, '--repo', targetRepository], value)
    }
    stage = 'verify secret'
    if (!listNames('secret').includes(name)) {
      throw new Error('Secret is not present')
    }
    if (source === 'organization') {
      return { name, status: 'copied', organizationVariableRetained: true }
    }
    return finishRepositoryVariableMigration({
      execute,
      listNames,
      name,
      repository,
      retained,
      setStage(value) {
        stage = value
      },
      sourceRepository,
      targetRepository,
      variableRepository,
    })
  } catch {
    throw Object.assign(
      new Error(
        `Remote CI variable migration failed. Where: ${stage}. Saw an unsuccessful or invalid response; wanted verified secret storage. Fix: check repository access and retry.`,
      ),
      { code: 'ERR_REMOTE_CI_VARIABLE_MIGRATION', stage },
    )
  }
}

export function main(
  options: {
    argv?: string[] | undefined
    migrate?: typeof migrateRemoteCiVariable | undefined
    origin?: (() => string | undefined) | undefined
  } = {},
): ScriptResult {
  const plan = remoteCiVariableMigrationPlan(
    getScriptArgs({ argv: options.argv }),
    (options.origin ?? (() => getOriginRemoteUrl(REPO_ROOT)))(),
  )
  const result = (options.migrate ?? migrateRemoteCiVariable)(plan)
  getScriptLogger().log(`${result.name}: ${result.status}`)
  return { exitCode: 0, data: result }
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Migrate a declared remote CI variable to a secret.',
  help: 'Usage: pnpm run ci:remote:variables:migrate NAME [--repository OWNER/REPO] [--source repository|organization] [--source-repository OWNER/REPO] [--json]\nCopies the selected declared variable to a same-name secret and verifies the secret before removing a duplicate target variable. Source variables remain unchanged. No credential values are printed.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
