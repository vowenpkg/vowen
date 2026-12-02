#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { repositoryContainsTarget } from '../../../template/base/universal/.git-hooks/_shared/repo-containment.mts'
import { hasSourceExtension } from '../constants/source-extensions.mts'
import { gitSync } from '../git/exec.mts'
import { probeMembership } from '../member/vowen-membership.mts'
import { VOWEN_CACHE_DIR, REPO_ROOT } from '../paths.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

export interface ConsumerSourceSnapshot {
  readonly schemaVersion: 1
  readonly repo: string
  readonly slug: string
  readonly revision: string
  readonly complete: true
  readonly files: ReadonlyArray<{
    readonly path: string
    readonly text: string
  }>
}

function readRevisionGit(args: readonly string[]): string {
  const result = gitSync(args, { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0) {
    throw new Error(
      'Consumer capture failed. Where: Git revision reader. Saw an unreadable source revision; wanted complete committed source. Fix: repair the checkout and retry pnpm run audit:consumer-source.',
    )
  }
  return String(result.stdout)
}

export function captureConsumerSource(): ConsumerSourceSnapshot {
  const member = probeMembership(REPO_ROOT)
  if (!member.member || !member.slug) {
    throw new Error(
      'Consumer identity is unverified. Where: origin remote. Saw a non-member; wanted a roster member. Fix: configure the correct origin before capture.',
    )
  }
  const revision = readRevisionGit(['rev-parse', 'HEAD^{commit}']).trim()
  if (!/^[a-f0-9]{40}$/i.test(revision)) {
    throw new Error(
      'Consumer revision is invalid. Where: HEAD. Saw an invalid revision; wanted a full commit SHA. Fix: repair HEAD before capture.',
    )
  }
  const paths = readRevisionGit(['ls-tree', '-r', '-z', revision])
    .split('\0')
    .filter(Boolean)
    .flatMap(entry => {
      const tab = entry.indexOf('\t')
      const file = entry.slice(tab + 1)
      if (!hasSourceExtension(file) && !/\.(?:cjs|cts|jsx|tsx)$/.test(file)) {
        return []
      }
      if (!/^100(?:644|755) blob /.test(entry)) {
        throw new Error(
          `Consumer source is not a regular committed file: ${file}`,
        )
      }
      return [file]
    })
  const files = paths.map(file => ({
    __proto__: null,
    path: file,
    text: readRevisionGit(['show', `${revision}:${file}`]),
  }))
  return {
    schemaVersion: 1,
    repo: member.slug.split('/')[1]!,
    slug: member.slug,
    revision,
    complete: true,
    files,
  }
}

export function main(): void {
  const snapshot = captureConsumerSource()
  const output = path.join(
    VOWEN_CACHE_DIR,
    'consumer-evidence',
    `${snapshot.repo}.json`,
  )
  if (!repositoryContainsTarget(REPO_ROOT, output)) {
    throw new Error(
      'Consumer output escapes the repository. Where: evidence cache. Saw an external destination; wanted contained output. Fix: remove the escaping cache symlink.',
    )
  }
  mkdirSync(path.dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(snapshot)}\n`)
}

const SCRIPT_META: ScriptMeta = {
  describe: 'captures committed consumer source from the active repository',
  help: 'Usage: pnpm run audit:consumer-source',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
