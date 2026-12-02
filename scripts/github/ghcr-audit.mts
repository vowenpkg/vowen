#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import process from 'node:process'

import {
  ghcrContainerPackageUrl,
  ghcrContainerSettingsUrl,
  ghcrOrgPackagesSettingsUrl,
} from '../../.vowen/scripts/github/ghcr-package.mts'
import { isMainModule, runMain } from '../../packages/check/codify/runtime.mts'
import type { ScriptMeta } from '../../packages/check/codify/runtime.mts'

export const scriptMeta: ScriptMeta = {
  describe:
    'Audit GHCR container packages, visibility, and canonical URLs for an owner',
  help: 'Usage: node scripts/github/ghcr-audit.mts [--org <owner>] [--dry-run] [--json]',
  json: 'native',
  intents: [
    'audit ghcr package visibility and annotations',
    'check ghcr package visibility and links',
    'audit ghcr packages',
  ],
  replaces: [
    'gh api /users/*/packages/container*',
    'gh api /orgs/*/packages/container*',
  ],
}

export function buildGhcrPackageUrl(owner: string, pkgName: string): string {
  return ghcrContainerPackageUrl(owner, pkgName)
}

export function main(argv = process.argv.slice(2)): number {
  const dryRun = argv.includes('--dry-run')
  const json = argv.includes('--json')
  const orgIdx = argv.indexOf('--org')
  const org = orgIdx !== -1 && argv[orgIdx + 1] ? argv[orgIdx + 1] : 'vowenpkg'
  const orgSettingsUrl = ghcrOrgPackagesSettingsUrl(org)

  if (dryRun) {
    if (json) {
      console.log(
        JSON.stringify({
          ok: true,
          dryRun: true,
          org,
          orgSettingsUrl,
          packages: [],
        }),
      )
    } else {
      console.log(
        `DRY RUN: would audit GHCR packages for ${org} (${orgSettingsUrl})`,
      )
    }
    return 0
  }

  const result = spawnSync(
    'gh',
    ['api', `/orgs/${encodeURIComponent(org)}/packages?package_type=container`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const status = result.status ?? 1
  if (status !== 0) {
    if (json) {
      console.log(
        JSON.stringify({
          ok: false,
          org,
          orgSettingsUrl,
          error: (result.stderr || '').trim(),
        }),
      )
    } else if (result.stderr) {
      process.stderr.write(result.stderr)
    }
    return status
  }

  const rawPackages = JSON.parse(result.stdout || '[]') as Array<{
    name?: string
    visibility?: string
  }>
  const packages = rawPackages
    .filter(pkg => typeof pkg.name === 'string' && pkg.name.length > 0)
    .map(pkg => ({
      name: pkg.name!,
      visibility: pkg.visibility ?? 'unknown',
      url: ghcrContainerPackageUrl(org, pkg.name!),
      settingsUrl: ghcrContainerSettingsUrl(org, pkg.name!),
    }))

  if (json) {
    console.log(JSON.stringify({ ok: true, org, orgSettingsUrl, packages }))
  } else {
    console.log(`Org settings: ${orgSettingsUrl}`)
    for (const pkg of packages) {
      console.log(
        `${pkg.name}\t${pkg.visibility}\t${pkg.url}\t${pkg.settingsUrl}`,
      )
    }
  }
  return 0
}

if (isMainModule(import.meta.url)) {
  runMain(main, scriptMeta)
}
