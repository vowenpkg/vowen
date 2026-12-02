import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { nodeModulesBinPath } from '../../.vowen/scripts/paths.mts'
import { generateActionsLockForRepository } from '../../.vowen/scripts/workflow/actions-lock/actions-lock.mts'

type CommandRunner = (
  file: string,
  args: readonly string[],
  options?: { cwd?: string; timeout?: number },
) => string

export function parseGitHubRemote(remote: string): string | undefined {
  const normalized = remote.trim().replace(/\.git$/u, '')
  const match =
    /^(?:https?:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/iu.exec(
      normalized,
    )
  return match?.[1]
}

export function codeQualitySettingsUrl(repository: string): string {
  const [owner, name, ...extra] = repository.split('/')
  if (
    extra.length ||
    !owner ||
    !name ||
    owner === '.' ||
    owner === '..' ||
    name === '.' ||
    name === '..' ||
    !/^[\w.-]+$/u.test(owner) ||
    !/^[\w.-]+$/u.test(name)
  ) {
    throw new Error(`Invalid GitHub repository: ${repository}`)
  }
  return `https://github.com/${repository}/settings/code-security/quality`
}

export function browserSessionName(repository: string): string {
  return `vowen-code-coverage-${repository.toLowerCase().replaceAll('/', '-')}`
}

function defaultRunner(
  file: string,
  args: readonly string[],
  options: { cwd?: string; timeout?: number } = {},
): string {
  return execFileSync(file, [...args], {
    cwd: options.cwd,
    timeout: options.timeout ?? 90_000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

export function repositoryFromOrigin(
  root: string,
  run: CommandRunner = defaultRunner,
): string {
  const remote = run('git', ['remote', 'get-url', 'origin'], { cwd: root })
  const repository = parseGitHubRemote(remote)
  if (!repository) {
    throw new Error('The origin remote must point to a github.com repository.')
  }
  return repository
}

export async function generateActionsLock(
  root: string,
  generate: typeof generateActionsLockForRepository = generateActionsLockForRepository,
): Promise<void> {
  const result = await generate(root, [
    '.github/workflows/vowen-code-coverage.yml',
  ])
  if (result.exitCode !== 0) {
    throw new Error('Could not update .github/workflows/actions.lock.')
  }
}

export function enableCodeQualityWithBrowser(
  repository: string,
  options: {
    root?: string
    binary?: string
    run?: CommandRunner
  } = {},
): 'enabled' | 'already-enabled' | 'manual' {
  const root = options.root ?? process.cwd()
  const binary = options.binary ?? nodeModulesBinPath('agent-browser')
  const run = options.run ?? defaultRunner
  const session = browserSessionName(repository)
  const url = codeQualitySettingsUrl(repository)
  const browser = (...args: string[]) =>
    run(binary, ['--session', session, ...args], { cwd: root })

  try {
    browser('--auto-connect', 'get', 'url')
    browser('open', url)
    browser('wait', '--load', 'domcontentloaded')
    const activeUrl = browser('get', 'url')
    const body = browser('get', 'text', 'body')
    if (/github\.com\/(?:login|sessions)(?:[/?#]|$)/iu.test(activeUrl)) {
      console.log(
        `Sign in to GitHub in the browser, then enable Code Quality: ${url}`,
      )
      return 'manual'
    }
    if (!body.includes('Enable code quality')) {
      if (
        /Code Quality analysis[\s\S]{0,120}\bOn\b/iu.test(body) ||
        body.includes('Disable code quality')
      ) {
        console.log(
          'GitHub Code Quality is already enabled for this repository.',
        )
        return 'already-enabled'
      }
      console.log(
        `Review repository access, plan eligibility, and permissions in GitHub: ${url}`,
      )
      return 'manual'
    }

    browser('click', 'text=Enable code quality')
    browser('wait', '--text', 'Save changes')
    browser('click', 'text=Save changes')
    browser('wait', '--load', 'networkidle')
    const saved = browser('get', 'text', 'body')
    if (saved.includes('Enable code quality')) {
      throw new Error(
        'GitHub still shows Code Quality as disabled after saving.',
      )
    }
    console.log('Enabled GitHub Code Quality for this repository.')
    return 'enabled'
  } catch (error) {
    console.log(
      `Finish enabling GitHub Code Quality in the browser: ${url}\n${error instanceof Error ? error.message : String(error)}`,
    )
    return 'manual'
  }
}

export async function setupGithubCodeCoverage(
  root: string,
  options: {
    enable?: boolean
    generateLock?: typeof generateActionsLockForRepository
    run?: CommandRunner
  } = {},
): Promise<'enabled' | 'already-enabled' | 'manual' | 'workflow-only'> {
  await generateActionsLock(root, options.generateLock)
  if (!options.enable) return 'workflow-only'
  const repository = repositoryFromOrigin(root, options.run)
  return enableCodeQualityWithBrowser(repository, { root, run: options.run })
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      enable: { type: 'boolean' },
      help: { type: 'boolean' },
      root: { type: 'string', default: process.cwd() },
    },
  })
  if (values.help) {
    console.log(
      'Usage: node scripts/setup/github-code-coverage.mts --root <repo> [--enable]',
    )
    return 0
  }
  const state = await setupGithubCodeCoverage(path.resolve(values.root), {
    enable: values.enable,
  })
  if (state === 'workflow-only') {
    console.log('Updated the GitHub Actions lock for the coverage workflow.')
  }
  return 0
}

if (
  process.argv[1] &&
  path.basename(process.argv[1]) === 'github-code-coverage.mts' &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main().then(
    code => {
      process.exitCode = code
    },
    error => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    },
  )
}
