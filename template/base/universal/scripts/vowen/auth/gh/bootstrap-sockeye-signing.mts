import process from 'node:process'

import { safeProcessEnv } from '@fleet/lib-stable/env/rewire'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { GH_TOKEN_PASSTHROUGH_ENV } from './sockeye.mts'

export interface SockeyeBootstrapProcessResult {
  status: number | null
  stdout: string
  error?: unknown | undefined
}

export interface SockeyeBootstrapOptions {
  cwd?: string | undefined
  environment?: Readonly<Record<string, string | undefined>> | undefined
  run?:
    | ((
        command: string,
        args: string[],
        options: {
          cwd: string
          env: Record<string, string>
          encoding: 'utf8'
          shell: false
          stdio: ['ignore', 'pipe', 'pipe']
          timeout: number
        },
      ) => SockeyeBootstrapProcessResult)
    | undefined
}

export function runSockeyeSigningBootstrap(
  args: readonly string[],
  options: SockeyeBootstrapOptions = {},
): { code: number } {
  const expectedSha = args[0] ?? ''
  if (args.length !== 1 || !/^[a-f0-9]{40}$/.test(expectedSha)) {
    throw new Error(
      'Sockeye signing bootstrap rejected. Where: pnpm gh. Saw invalid arguments; wanted one full commit SHA. Fix: run pnpm gh bootstrap:sockeye-signing <full-sha> from Sockeye main.',
    )
  }
  const sourceEnvironment = options.environment ?? safeProcessEnv() ?? {}
  const env: Record<string, string> = Object.create(null)
  for (const name of GH_TOKEN_PASSTHROUGH_ENV) {
    const value = sourceEnvironment[name]
    if (value !== undefined) {
      env[name] = value
    }
  }
  env['GH_HOST'] = 'github.com'
  env['GH_PROMPT_DISABLED'] = '1'
  env['GIT_TERMINAL_PROMPT'] = '0'
  const run = options.run ?? spawnSync
  function readBootstrapCommand(
    command: string,
    commandArgs: string[],
  ): string {
    const result = run(command, commandArgs, {
      cwd: options.cwd ?? process.cwd(),
      env,
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    })
    if (result.status !== 0 || result.error) {
      throw new Error(
        'Sockeye signing bootstrap failed. Where: native command. Saw a failed command; wanted a verified Sockeye main checkout and native GitHub login. Fix: verify the checkout and run `pnpm gh login` and retry. A failed dispatch may have reached GitHub; check its runs before retrying.',
      )
    }
    return result.stdout.trim()
  }
  const branch = readBootstrapCommand('git', [
    'symbolic-ref',
    '--short',
    'HEAD',
  ])
  const sha = readBootstrapCommand('git', ['rev-parse', 'HEAD'])
  const origin = readBootstrapCommand('git', ['remote', 'get-url', 'origin'])
  if (
    branch !== 'main' ||
    sha !== expectedSha ||
    ![
      'https://github.com/example-org/sockeye',
      'https://github.com/example-org/sockeye.git',
      'git@github.com:example-org/sockeye.git',
      'ssh://git@github.com/example-org/sockeye.git',
    ].includes(origin)
  ) {
    throw new Error(
      'Sockeye signing bootstrap rejected. Where: local checkout. Saw a different repository, branch, or SHA; wanted example-org/sockeye main at the supplied SHA. Fix: run from the matching Sockeye checkout.',
    )
  }
  const remoteSha = readBootstrapCommand('gh', [
    'api',
    '--hostname',
    'github.com',
    'repos/example-org/sockeye/git/ref/heads/main',
    '--jq',
    '.object.sha',
  ])
  if (remoteSha !== expectedSha) {
    throw new Error(
      'Sockeye signing bootstrap rejected. Where: remote main. Saw a different SHA; wanted the supplied local HEAD. Fix: publish the intended commit before dispatch.',
    )
  }
  readBootstrapCommand('gh', [
    'workflow',
    'run',
    'release-sign-macos.yml',
    '--repo',
    'example-org/sockeye',
    '--ref',
    'main',
    '-f',
    'adhoc=false',
  ])
  return { code: 0 }
}
