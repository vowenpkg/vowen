import { spawnSync } from '../../../../../../scripts/vowen/process/child-process.mts'
import { existsSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { errorMessage } from '../../../../../../scripts/vowen/errors/message.mts'
import { resolvePnpmCommand } from '../../../../../../scripts/vowen/process/pnpm-command.mts'
import {
  originRepoSlug,
  viewerHasPushAdmin,
} from '../../../../../hooks/vowen/_shared/push-admin.mts'

export interface RunResult {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

export interface CascadeDeliveryResult {
  allowPrFallback: boolean
  retainWorktree: boolean
  result: RunResult
}

export function cascadeAdminReceiptMatches(
  stdout: string,
  branch: string,
  sourceSha: string,
): boolean {
  const receipt: unknown = JSON.parse(stdout)
  if (receipt === null || typeof receipt !== 'object') {
    return false
  }
  const outcome: unknown = Reflect.get(receipt, 'data')
  return (
    Reflect.get(receipt, 'ok') === true &&
    outcome !== null &&
    typeof outcome === 'object' &&
    Reflect.get(outcome, 'commitDelivered') === 'delivered' &&
    Reflect.get(outcome, 'protectionsRestored') === true &&
    Reflect.get(outcome, 'sourceSha') === sourceSha &&
    Reflect.get(outcome, 'branch') === branch
  )
}

export function pushCascadeDefaultBranch(config: {
  branch: string
  env: NodeJS.ProcessEnv
  expectedRepo: string
  sourceSha: string
  keelRoot: string
  worktree: string
}): CascadeDeliveryResult {
  const { branch, env, expectedRepo, sourceSha, keelRoot, worktree } = config
  if (!/^[a-f0-9]{40}$/u.test(sourceSha)) {
    return {
      allowPrFallback: false,
      retainWorktree: true,
      result: {
        status: 1,
        stdout: '',
        stderr:
          'Cascade source commit is invalid. Where: member worktree HEAD. Saw an incomplete SHA; wanted a full captured commit. Fix: read the worktree HEAD before delivery.',
      },
    }
  }
  const actualRepo = originRepoSlug(worktree).toLowerCase()
  if (!actualRepo || actualRepo !== expectedRepo.toLowerCase()) {
    return {
      allowPrFallback: false,
      retainWorktree: true,
      result: {
        status: 1,
        stdout: '',
        stderr: `Cascade destination is invalid. Where: ${worktree}. Saw a different or ambiguous origin; wanted ${expectedRepo}. Fix: correct the origin push destination.`,
      },
    }
  }
  if (!viewerHasPushAdmin(worktree)) {
    return {
      allowPrFallback: true,
      retainWorktree: false,
      result: runCascadeCommand(
        'git',
        ['push', '--no-verify', 'origin', `${sourceSha}:${branch}`],
        { cwd: worktree, env },
      ),
    }
  }
  try {
    const command = resolvePnpmCommand(
      [
        'run',
        '--silent',
        'github:admin:push',
        '--repo-root',
        worktree,
        '--expected-source',
        sourceSha,
        '--json',
      ],
      { requireInstalled: true },
    )
    const result = runCascadeCommand(command.command, command.args, {
      cwd: keelRoot,
      env,
    })
    if (result.status !== 0) {
      return { allowPrFallback: false, retainWorktree: true, result }
    }
    if (cascadeAdminReceiptMatches(result.stdout, branch, sourceSha)) {
      return { allowPrFallback: false, retainWorktree: false, result }
    }
    return {
      allowPrFallback: false,
      retainWorktree: true,
      result: {
        ...result,
        status: 1,
        stderr:
          'Admin cascade receipt is invalid. Where: registered admin push. Saw an unconfirmed outcome; wanted exact delivery and restored protections. Fix: resolve the recorded delivery or recovery state.',
      },
    }
  } catch (error) {
    return {
      allowPrFallback: false,
      retainWorktree: true,
      result: { status: 1, stdout: '', stderr: errorMessage(error) },
    }
  }
}

export function runCascadeCommand(
  cmd: string,
  args: string[],
  config: { cwd: string; env?: NodeJS.ProcessEnv | undefined },
): RunResult {
  const result = spawnSync(cmd, args, {
    cwd: config.cwd,
    env: config.env ?? process.env,
    encoding: 'utf8',
  })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

export function gitCascade(cwd: string, args: string[]): RunResult {
  return runCascadeCommand('git', args, { cwd })
}

export function gitSilentCascade(cwd: string, args: string[]): void {
  spawnSync('git', args, { cwd, stdio: 'ignore' })
}

export function logCascadeTail(
  output: string,
  count: number,
  log: (line: string) => void,
): void {
  const lines = output.split(/\r?\n/u).filter(Boolean)
  const tail = lines.slice(-count)
  for (let index = 0, { length } = tail; index < length; index += 1) {
    log(tail[index]!)
  }
}

export function resolveCascadeBase(source: string): string {
  const sym = gitCascade(source, ['symbolic-ref', 'refs/remotes/origin/HEAD'])
  if (sym.status === 0) {
    return sym.stdout.trim().replace(/^refs\/remotes\/origin\//u, '')
  }
  for (const candidate of ['main', 'master']) {
    if (
      gitCascade(source, [
        'show-ref',
        '--verify',
        '--quiet',
        `refs/remotes/origin/${candidate}`,
      ]).status === 0
    ) {
      return candidate
    }
  }
  return 'main'
}

export function resolveCascadeLocalCheckout(
  projects: string,
  canonical: string,
): string | undefined {
  let candidate = path.join(projects, canonical)
  if (existsSync(path.join(candidate, '.git'))) {
    return candidate
  }
  candidate = canonical.startsWith('socket-')
    ? path.join(projects, canonical.slice('socket-'.length))
    : path.join(projects, `socket-${canonical}`)
  if (existsSync(path.join(candidate, '.git'))) {
    return candidate
  }
  return undefined
}
