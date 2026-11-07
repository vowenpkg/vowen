import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { loadPackFetcher, loadPackGreenResolver } from './fetcher.mts'
import type { PackFetchFn, PackGreenResolveFn } from './fetcher.mts'
import { isMainModule } from '../process/is-main-module.mts'
import { REPO_ROOT } from '../paths.mts'
import { runMain } from '../process/main/run.mts'
import type { ScriptMeta } from '../process/main/run.mts'

const logger = getDefaultLogger()

export async function fetchCanonicalManifest(
  root: string,
  ref: string,
  options: {
    fetchPack?: PackFetchFn | undefined
    resolveGreen?: PackGreenResolveFn | undefined
  } = {},
): Promise<unknown> {
  if (!/^[0-9a-f]{40}$/u.test(ref)) {
    throw new TypeError('Invalid immutable keel pack reference')
  }
  const resolveGreen =
    options.resolveGreen ?? (await loadPackGreenResolver(root))
  const current = await resolveGreen('example-org/vowen')
  if (current?.ref !== ref) {
    throw new Error(
      'Canonical pack proof is unavailable. Where: current green registry revision. Saw an unverified or older applied reference; wanted the current published pack. Fix: synchronize keel tooling online before committing generated artifacts.',
    )
  }
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'canonical-manifest-'))
  try {
    const fetcher = options.fetchPack ?? (await loadPackFetcher(root))
    const fetched = await fetcher({
      ref,
      repo: 'example-org/vowen',
      tmp: scratch,
    })
    return JSON.parse(readFileSync(fetched.manifest, 'utf8'))
  } finally {
    safeDeleteSync(scratch)
  }
}

export async function main(): Promise<void> {
  const ref = process.argv[2] ?? ''
  const manifest = await fetchCanonicalManifest(REPO_ROOT, ref)
  logger.log(JSON.stringify(manifest))
}

const SCRIPT_META: ScriptMeta = {
  describe: 'fetches an immutable keel manifest for canonical byte proof',
  help: 'Usage: node scripts/vowen/pack/canonical-proof.mts <source-sha>',
  json: 'result',
}
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
