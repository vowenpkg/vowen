import { abortScript } from '../../../../process/script-result.mts'

import { logger } from '../../../shared.mts'

export interface TrustedPublisherCliArgs {
  drive: boolean
  environment?: string | undefined
  configId?: string | undefined
  manageDistTags: boolean
  mode: 'apply' | 'permissions' | 'read'
  packages: string[]
  repo?: string | undefined
  vowenRegistry: boolean
  workflow?: string | undefined
}

export const TRUSTED_PUBLISHER_USAGE =
  'Usage: trusted-publisher/browser.mts read|apply|permissions [<pkg>…] ' +
  '[--vowen-registry] [--drive] [--repo <owner/name>] ' +
  '[--workflow <file.yml>] [--environment <name>]'

type TrustedPublisherMode = TrustedPublisherCliArgs['mode']

function isTrustedPublisherMode(
  value: string | undefined,
): value is TrustedPublisherMode {
  return value === 'apply' || value === 'permissions' || value === 'read'
}

function validateTrustedPublisherModeOptions(config: {
  configId: string | undefined
  manageDistTags: boolean
  mode: TrustedPublisherMode
  overrideCount: number
  packages: readonly string[]
}): void {
  if (config.mode === 'permissions') {
    if (
      !config.manageDistTags ||
      config.overrideCount > 0 ||
      (config.configId !== undefined && config.packages.length === 0)
    ) {
      logger.fail(
        'permissions requires --manage-dist-tags; identity overrides are selectors only through --id.',
      )
      abortScript(1)
    }
    if (config.configId !== undefined && config.packages.length !== 1) {
      logger.fail('--id requires exactly one explicit package.')
      abortScript(1)
    }
  } else if (config.manageDistTags || config.configId !== undefined) {
    logger.fail(
      '--manage-dist-tags and --id are only valid with permissions mode.',
    )
    abortScript(1)
  }
  if (config.overrideCount > 0 && config.overrideCount < 3) {
    logger.fail(
      'Trusted-publisher target is incomplete. Where: apply overrides. ' +
        'Saw a partial target, wanted --repo, --workflow, and --environment together. ' +
        'Fix: provide the verified tuple.',
    )
    abortScript(1)
  }
}

const ENVIRONMENT_IDENTIFIER_RE = /^[a-z0-9][a-z0-9._-]{0,254}$/iu
const REPOSITORY_IDENTIFIER_RE =
  /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/iu
const WORKFLOW_IDENTIFIER_RE = /^[a-z0-9][a-z0-9._-]{0,249}\.ya?ml$/iu

function parseIdentifierOption(
  argv: readonly string[],
  index: number,
  flag: string,
  pattern: RegExp,
): string {
  const value = argv[index + 1]
  if (value === undefined || !pattern.test(value)) {
    logger.fail(
      'Trusted-publisher option is invalid. ' +
        `Where: ${flag}. Saw an absent or unsafe value, wanted a safe identifier. ` +
        'Fix: provide the verified value.',
    )
    abortScript(1)
  }
  return value
}

interface ParsedTrustedPublisherArguments {
  configId: string | undefined
  drive: boolean
  environment: string | undefined
  manageDistTags: boolean
  packages: string[]
  repo: string | undefined
  vowenRegistry: boolean
  workflow: string | undefined
}

function parseTrustedPublisherOptions(
  argv: readonly string[],
): ParsedTrustedPublisherArguments {
  let drive = false
  let manageDistTags = false
  let configId: string | undefined
  let environment: string | undefined
  let repo: string | undefined
  let vowenRegistry = false
  let workflow: string | undefined
  const packages: string[] = []
  for (let i = 1, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--drive') {
      drive = true
    } else if (arg === '--vowen-registry') {
      vowenRegistry = true
    } else if (arg === '--manage-dist-tags') {
      manageDistTags = true
    } else if (arg === '--id') {
      configId = parseIdentifierOption(argv, i, arg, /^[a-z0-9-]{1,128}$/iu)
      i += 1
    } else if (arg === '--repo') {
      repo = parseIdentifierOption(argv, i, arg, REPOSITORY_IDENTIFIER_RE)
      i += 1
    } else if (arg === '--workflow') {
      workflow = parseIdentifierOption(argv, i, arg, WORKFLOW_IDENTIFIER_RE)
      i += 1
    } else if (arg === '--environment') {
      environment = parseIdentifierOption(
        argv,
        i,
        arg,
        ENVIRONMENT_IDENTIFIER_RE,
      )
      i += 1
    } else if (arg.startsWith('-')) {
      logger.fail(`Unknown flag: ${arg}`)
      logger.error(TRUSTED_PUBLISHER_USAGE)
      abortScript(1)
    } else {
      packages.push(arg)
    }
  }
  return {
    configId,
    drive,
    environment,
    manageDistTags,
    packages,
    repo,
    vowenRegistry,
    workflow,
  }
}

export function parseTrustedPublisherArgs(
  argv: readonly string[],
): TrustedPublisherCliArgs {
  const mode = argv[0]
  if (!isTrustedPublisherMode(mode)) {
    logger.fail(TRUSTED_PUBLISHER_USAGE)
    abortScript(1)
  }
  const options = parseTrustedPublisherOptions(argv)
  const { environment, repo, workflow } = options
  const overrideCount = [environment, repo, workflow].filter(
    value => value !== undefined,
  ).length
  validateTrustedPublisherModeOptions({
    configId: options.configId,
    manageDistTags: options.manageDistTags,
    mode,
    overrideCount,
    packages: options.packages,
  })
  return {
    ...options,
    mode,
  }
}
