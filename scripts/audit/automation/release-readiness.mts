import { desiredTrustedPublisher } from '../../../.vowen/scripts/registry/npm/settings/trusted-publisher/plan.mts'
import { listOutputMatches } from '../../../.vowen/scripts/registry/npm/settings/trust.mts'
import { resolveNpmStageCommand } from '../../../.vowen/scripts/registry/npm/stage-command.mts'
import { listStagedPackages } from '../../../.vowen/scripts/registry/npm/shared.mts'
import { withBrowseTask } from '../../../.vowen/scripts/browser/browse/task.mts'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveCratesToken } from '../../../.vowen/scripts/registry/cargo/placeholder.mts'
import {
  readCargoPublishSurface,
  buildTrustedPublisherTarget,
  listGitHubConfigs,
  matchesTarget,
} from '../../../.vowen/scripts/registry/cargo/trusted-publisher.mts'
import { parseArgs } from 'node:util'

export const meta = {
  describe: 'Audit release readiness across npm and crates.io trusted-publisher configs.',
  help: 'Usage: node scripts/audit/automation/release-readiness.mts [--repo <owner/name>]',
  json: true,
} as const

type Options = {
  repo?: string
  npm?: string
  crate?: string
  checkout?: string
  depot?: string
}
type Dependencies = {
  log?: typeof console.log
  spawnSync?: typeof spawnSync
  desiredTrustedPublisher?: typeof desiredTrustedPublisher
  listOutputMatches?: typeof listOutputMatches
  resolveNpmStageCommand?: typeof resolveNpmStageCommand
  listStagedPackages?: typeof listStagedPackages
  withBrowseTask?: typeof withBrowseTask
  resolveCratesToken?: typeof resolveCratesToken
  readCargoPublishSurface?: typeof readCargoPublishSurface
  buildTrustedPublisherTarget?: typeof buildTrustedPublisherTarget
  listGitHubConfigs?: typeof listGitHubConfigs
  matchesTarget?: typeof matchesTarget
  setExitCode?: (value: number) => void
}
export async function releaseReadiness(v: Options, deps: Dependencies = {}) {
  if (
    !v.repo ||
    !/^[\w.-]+\/[\w.-]+$/.test(v.repo) ||
    (!v.npm && !v.crate && !v.depot)
  )
    throw new Error(
      'Use --repo OWNER/REPO [--npm PACKAGE] [--crate CRATE --checkout PATH] [--depot ORGANIZATION_ID]',
    )
  const log = deps.log ?? console.log
  const spawn = deps.spawnSync ?? spawnSync
  let exitCode = 0
  const fail = () => {
    exitCode = 1
  }
  const probe = (
    label: string,
    cmd: string,
    args: string[],
    cwd = process.cwd(),
  ) => {
    log('\n' + label)
    const result = spawn(cmd, args, { cwd, encoding: 'utf8', timeout: 90_000 })
    if (result.status !== 0) {
      log(
        'Unable to verify (' +
          (result.error?.message ?? 'exit ' + result.status) +
          ')',
      )
      fail()
      return false
    }
    log(result.stdout.trim() || 'Command completed')
    return true
  }
  if (v.npm) {
    if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(v.npm) || v.npm.startsWith('-'))
      throw new Error('Invalid npm package')
    const npm = (deps.resolveNpmStageCommand ?? resolveNpmStageCommand)()
    if (
      probe(
        'npm account',
        npm.command,
        [...npm.argsPrefix, 'whoami'],
        deps.tmpdir ?? tmpdir(),
      )
    ) {
      const listing = spawn(
        npm.command,
        [...npm.argsPrefix, 'trust', 'list', v.npm, '--json'],
        { cwd: deps.tmpdir ?? tmpdir(), encoding: 'utf8', timeout: 60_000 },
      )
      const desired = (deps.desiredTrustedPublisher ?? desiredTrustedPublisher)(
        { pkg: v.npm, repoOverride: v.repo },
      )
      const verified =
        listing.status === 0 &&
        desired &&
        (deps.listOutputMatches ?? listOutputMatches)(listing.stdout, desired)
      log(
        'Publisher',
        v.npm,
        desired?.workflowFilename,
        verified ? 'verified' : 'missing, different or unreadable',
      )
      if (!verified) fail()
      try {
        const staged = (
          await (deps.listStagedPackages ?? listStagedPackages)()
        ).filter(
          (entry: { name: string; version: string }) => entry.name === v.npm,
        )
        log(
          'Pending approvals:',
          staged.map(
            (entry: { name: string; version: string }) => entry.version,
          ),
        )
      } catch {
        log('Unable to verify staged approvals')
        fail()
      }
    }
  }
  if (v.crate) {
    if (!/^[a-zA-Z0-9_][\w-]*$/.test(v.crate) || !v.checkout)
      throw new Error('Specify the crate and its checkout')
    const token = await (deps.resolveCratesToken ?? resolveCratesToken)()
    if (!token) {
      log('Crates.io publisher access requires authentication')
      fail()
    } else {
      const surface = await (
        deps.readCargoPublishSurface ?? readCargoPublishSurface
      )(resolve(v.checkout, '.github/workflows'))
      const target = (
        deps.buildTrustedPublisherTarget ?? buildTrustedPublisherTarget
      )(v.repo, surface, {})
      const rows = await (deps.listGitHubConfigs ?? listGitHubConfigs)(
        v.crate,
        token,
      )
      const ok = rows.some((row: Parameters<typeof matchesTarget>[0]) =>
        (deps.matchesTarget ?? matchesTarget)(row, target),
      )
      log(
        'Crates.io publisher',
        v.crate,
        target,
        ok ? 'verified' : 'missing or different',
      )
      if (!ok) fail()
    }
  }
  if (v.depot) {
    if (!/^[a-z0-9-]+$/i.test(v.depot))
      throw new Error('Invalid Depot organization ID')
    const url = 'https://depot.dev/orgs/' + v.depot
    await (deps.withBrowseTask ?? withBrowseTask)(
      {
        allowedOrigins: ['https://depot.dev', 'https://signin.depot.dev'],
        targetUrl: url,
        group: 'release-readiness',
      },
      async (task: {
        call: (
          method: string,
          params: Record<string, unknown>,
        ) => Promise<unknown>
      }) => {
        const ok = await task.call('eval', {
          expression: `(() => { const expected = new URL(${JSON.stringify(url)}); const prefix = expected.pathname + '/'; if (location.origin !== expected.origin || (location.pathname !== expected.pathname && !location.pathname.startsWith(prefix))) return false; if (performance.getEntriesByType('navigation')[0]?.responseStatus >= 400) return false; return [...document.links].some(a => a.origin === expected.origin && a.pathname.startsWith(prefix) && a.pathname.length > prefix.length) })()`,
        })
        log(
          'Depot organization',
          v.depot,
          ok
            ? 'reachable in signed-in Chrome'
            : 'requires sign-in or organization selection',
        )
        if (!ok) fail()
      },
    )
  }
  return exitCode
}
export async function main(
  argv = process.argv.slice(2),
  deps: Dependencies = {},
) {
  const { values } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string' },
      npm: { type: 'string' },
      crate: { type: 'string' },
      checkout: { type: 'string' },
      depot: { type: 'string' },
    },
  })
  const code = await releaseReadiness(values, deps)
  if (code)
    (
      deps.setExitCode ??
      ((value: number) => {
        process.exitCode = value
      })
    )(code)
  return code
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main()
