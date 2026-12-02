#!/usr/bin/env node
/**
 * Single-command Cargo release orchestrator: local checks -> CI wait ->
 * publish-cargo.yml -> git tag -> release-github.yml.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SCRIPT_META = {
  describe:
    'Single-command Cargo release orchestrator: local checks -> CI wait -> publish-cargo.yml -> git tag -> release-github.yml.',
  help: 'Usage: node packages/ship/scripts/publish-cargo.mts [--crate <name>] [--repo <owner/repo>] [--tag <vX.Y.Z>] [--skip-checks] [--skip-ci] [--dry-run] [--json]',
  json: 'result',
  intents: ['publish cargo crate', 'publish rust crate', 'cargo release'],
  replaces: ['cargo publish'],
} as const

export interface PublishCargoOptions {
  dryRun: boolean
  crate?: string
  repo?: string
  skipChecks: boolean
  skipCi: boolean
  tag?: string
}

export function parsePublishCargoArgs(argv: string[]): PublishCargoOptions {
  const opts: PublishCargoOptions = {
    dryRun: false,
    skipChecks: false,
    skipCi: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dry-run') {
      opts.dryRun = true
    } else if (arg === '--skip-checks') {
      opts.skipChecks = true
    } else if (arg === '--skip-ci') {
      opts.skipCi = true
    } else if (arg === '--crate' && argv[i + 1]) {
      opts.crate = argv[++i]
    } else if (arg === '--repo' && argv[i + 1]) {
      opts.repo = argv[++i]
    } else if (arg === '--tag' && argv[i + 1]) {
      opts.tag = argv[++i]
    }
  }
  return opts
}

function assertCargoManifest(root = process.cwd()): void {
  const cargoPath = join(root, 'Cargo.toml')
  if (!existsSync(cargoPath)) {
    throw new Error(
      'Cargo.toml not found; publish:cargo requires a Cargo repository.',
    )
  }
  const text = readFileSync(cargoPath, 'utf8')
  if (/^\s*publish\s*=\s*false\b/m.test(text)) {
    throw new Error('Cargo.toml has publish = false.')
  }
}

function resolveRepo(explicit?: string): string {
  if (explicit) {
    return explicit
  }
  const url = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
    encoding: 'utf8',
  }).trim()
  const match = url.match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/)
  if (!match?.[1]) {
    throw new Error(
      `Could not resolve GitHub repo from remote.origin.url: ${url}`,
    )
  }
  return match[1]
}

export async function runPublishCargo(
  opts: PublishCargoOptions,
): Promise<void> {
  assertCargoManifest()
  const repo = resolveRepo(opts.repo)
  console.log(
    `Publishing Cargo crates for ${repo}${opts.dryRun ? ' [dry-run]' : ''}`,
  )

  if (!opts.skipChecks) {
    execFileSync('cargo', ['test', '--workspace'], { stdio: 'inherit' })
  }

  if (!opts.skipCi) {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim()
    const raw = execFileSync(
      'gh',
      [
        'run',
        'list',
        '--repo',
        repo,
        '--commit',
        sha,
        '--workflow',
        'ci.yml',
        '--json',
        'conclusion,status',
      ],
      { encoding: 'utf8' },
    )
    const runs = JSON.parse(raw) as Array<{
      conclusion?: string
      status?: string
    }>
    if (
      !runs.some(r => r.status === 'completed' && r.conclusion === 'success')
    ) {
      throw new Error(`ci.yml has not passed for ${sha}`)
    }
  }

  const wfArgs = [
    'workflow',
    'run',
    'publish-cargo.yml',
    '--repo',
    repo,
    '-f',
    `dry_run=${opts.dryRun ? 'true' : 'false'}`,
  ]
  if (opts.crate) {
    wfArgs.push('-f', `crate=${opts.crate}`)
  }
  execFileSync('gh', wfArgs, { stdio: 'inherit' })

  if (opts.tag && !opts.dryRun) {
    execFileSync('git', ['tag', '-f', opts.tag], { stdio: 'inherit' })
    execFileSync('git', ['push', 'origin', opts.tag], { stdio: 'inherit' })
  }
}

if (
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  const argv = process.argv.slice(2)
  if (argv.includes('--describe')) {
    console.log(SCRIPT_META.describe)
  } else if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`${SCRIPT_META.describe}\n\n${SCRIPT_META.help}`)
  } else {
    const opts = parsePublishCargoArgs(argv)
    await runPublishCargo(opts)
    if (argv.includes('--json')) {
      console.log(JSON.stringify({ ok: true, ...opts }))
    }
  }
}
