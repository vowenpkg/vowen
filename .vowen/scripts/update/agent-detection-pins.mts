#!/usr/bin/env node
/**
 * Keep the std-env and @vercel/detect-agent source snapshots in `.gitmodules`
 * aligned with their published npm releases. The Vercel package lives inside
 * its monorepo, so resolve its release tag and retain only the
 * package directory in the sparse checkout.
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { parseBlocks } from '../gitmodules/hash.mts'
import { spawn } from '../process/child-process.mts'
import { REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const PINS = [
  {
    package: 'std-env',
    path: 'upstream/unjs--std-env',
    ownerRepo: 'unjs/std-env',
    repository: 'https://github.com/unjs/std-env.git',
    cone: ['src/', 'test/', 'package.json'],
    versionPrefix: 'std-env-v',
  },
  {
    package: '@vercel/detect-agent',
    path: 'upstream/vercel--vercel-detect-agent',
    ownerRepo: 'vercel/vercel',
    repository: 'https://github.com/vercel/vercel.git',
    cone: ['packages/detect-agent/'],
    versionPrefix: 'vercel-detect-agent-v',
    packagePath: 'packages/detect-agent/package.json',
  },
] as const

export interface NpmPin {
  version: string
}

export function parseNpmPin(value: unknown): NpmPin {
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    typeof value.version !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value.version)
  ) {
    throw new Error('npm metadata must contain a valid version')
  }
  return { version: value.version }
}

async function latestPublishedPin(packageName: string): Promise<NpmPin> {
  const encoded = packageName.startsWith('@')
    ? `@${encodeURIComponent(packageName.slice(1))}`
    : encodeURIComponent(packageName)
  const response = await fetch(`https://registry.npmjs.org/${encoded}/latest`)
  if (!response.ok) {
    throw new Error(
      `npm registry returned HTTP ${response.status} for ${packageName}`,
    )
  }
  return parseNpmPin(await response.json())
}

function sourceTag(packageName: string, version: string): string {
  return packageName === 'std-env' ? `v${version}` : `${packageName}@${version}`
}

async function resolveTagCommit(
  repository: string,
  tag: string,
): Promise<string | undefined> {
  const result = await spawn(
    'git',
    [
      'ls-remote',
      '--tags',
      repository,
      `refs/tags/${tag}`,
      `refs/tags/${tag}^{}`,
    ],
    { stdio: 'pipe', throws: false },
  )
  if (result.code !== 0) {
    throw new Error(
      `could not resolve ${tag} in ${repository}: ${String(result.stderr).trim()}`,
    )
  }
  const refs = String(result.stdout).trim().split(/\r?\n/u).filter(Boolean)
  const peeled = refs.find(line => line.endsWith(`refs/tags/${tag}^{}`))
  const direct = refs.find(line => line.endsWith(`refs/tags/${tag}`))
  const sha = (peeled ?? direct)?.split(/\s+/u)[0]
  return sha && /^[0-9a-f]{40}$/u.test(sha) ? sha : undefined
}

async function resolvePackageCommit(
  version: string,
  packagePath: string,
): Promise<string> {
  const url = `https://api.github.com/repos/vercel/vercel/commits?path=${encodeURIComponent(packagePath)}&per_page=100`
  const response = await fetch(url, {
    headers: { accept: 'application/vnd.github+json' },
  })
  if (!response.ok) {
    throw new Error(
      `GitHub API returned HTTP ${response.status} while resolving ${packagePath}`,
    )
  }
  const commits: unknown = await response.json()
  if (!Array.isArray(commits)) {
    throw new Error(`GitHub returned invalid commit history for ${packagePath}`)
  }
  for (const item of commits) {
    if (
      !item ||
      typeof item !== 'object' ||
      !('sha' in item) ||
      typeof item.sha !== 'string' ||
      !/^[0-9a-f]{40}$/u.test(item.sha)
    ) {
      continue
    }
    const source = await fetch(
      `https://raw.githubusercontent.com/vercel/vercel/${item.sha}/${packagePath}`,
    )
    if (!source.ok) {
      continue
    }
    const manifest: unknown = await source.json()
    if (
      manifest &&
      typeof manifest === 'object' &&
      'version' in manifest &&
      manifest.version === version
    ) {
      return item.sha
    }
  }
  throw new Error(
    `no ${packagePath} commit found for published version ${version}`,
  )
}

function currentBlock(
  pathname: string,
): ReturnType<typeof parseBlocks>[number] {
  const blocks = parseBlocks(
    readFileSync(path.join(REPO_ROOT, '.gitmodules'), 'utf8').split(/\r?\n/u),
  )
  const block = blocks.find(candidate => candidate.path === pathname)
  if (!block || !block.ref || !block.ownerRepo) {
    throw new Error(`missing complete .gitmodules pin for ${pathname}`)
  }
  return block
}

type Pin = (typeof PINS)[number]

async function updatePin(pin: Pin, apply: boolean): Promise<string> {
  const latest = await latestPublishedPin(pin.package)
  const tag = sourceTag(pin.package, latest.version)
  const latestSha = pin.packagePath
    ? await resolvePackageCommit(latest.version, pin.packagePath)
    : await resolveTagCommit(pin.repository, tag)
  if (!latestSha) {
    throw new Error(`release tag ${tag} not found in ${pin.repository}`)
  }
  const block = currentBlock(pin.path)
  if (block.ownerRepo !== pin.ownerRepo) {
    throw new Error(`${pin.path} must refer to ${pin.ownerRepo}`)
  }
  const sparse = readFileSync(path.join(REPO_ROOT, '.gitmodules'), 'utf8')
  const sectionStart = sparse.indexOf(`[submodule "${block.name}"]`)
  const section =
    sparse.slice(sectionStart).split(/\r?\n(?=\[submodule )/u, 1)[0] ?? ''
  if (!section.includes(`sparse-checkout = ${pin.cone.join(' ')}`)) {
    throw new Error(
      `${pin.path} sparse-checkout must be: ${pin.cone.join(' ')}`,
    )
  }
  const currentBranch = /^\s*branch\s*=\s*(\S+)\s*$/mu.exec(section)?.[1]
  const expectedBranch = pin.packagePath ? 'main' : tag
  const expectedLabel = `# ${pin.versionPrefix}${latest.version}`
  if (
    block.ref === latestSha &&
    block.headerPrefix === expectedLabel &&
    currentBranch === expectedBranch
  ) {
    return `${pin.package}@${latest.version}: current`
  }
  if (apply) {
    const result = await spawn(
      process.execPath,
      [
        '.vowen/scripts/gitmodules/hash.mts',
        '--set',
        pin.path,
        latestSha,
        '--label',
        `${pin.versionPrefix}${latest.version}`,
      ],
      { cwd: REPO_ROOT, stdio: 'inherit', throws: false },
    )
    if (result.code !== 0) {
      throw new Error(`failed to update ${pin.package} pin`)
    }
    if (!pin.packagePath) {
      const branch = await spawn(
        'git',
        [
          '-C',
          REPO_ROOT,
          'config',
          '-f',
          '.gitmodules',
          `submodule.${block.name}.branch`,
          tag,
        ],
        { stdio: 'pipe', throws: false },
      )
      if (branch.code !== 0) {
        throw new Error(`failed to set ${pin.path} release branch to ${tag}`)
      }
    }
  }
  return `${pin.package}@${latest.version}: ${block.ref.slice(0, 12)} → ${latestSha.slice(0, 12)}`
}

export async function updatePins({
  apply = false,
}: { apply?: boolean } = {}): Promise<string[]> {
  const updates: string[] = []
  for (const pin of PINS) {
    updates.push(await updatePin(pin, apply))
  }
  return updates
}

async function main(argv = process.argv.slice(2)): Promise<void> {
  const unknown = argv.filter(arg => arg !== '--apply' && arg !== '--json')
  if (unknown.length) {
    throw new Error(`unknown argument: ${unknown[0]}`)
  }
  const updates = await updatePins({ apply: argv.includes('--apply') })
  for (const update of updates) {
    console.log(update)
  }
  if (
    !argv.includes('--apply') &&
    updates.some(update => !update.endsWith(': current'))
  ) {
    process.exitCode = 2
  }
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'checks or updates the std-env and @vercel/detect-agent source pins',
  help: 'Usage: node .vowen/scripts/update/agent-detection-pins.mts [--apply] [--json]',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
