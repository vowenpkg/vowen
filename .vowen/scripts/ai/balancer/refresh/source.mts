import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { spawn } from '../../../process/child-process.mts'

import { sharedClaudeHooksVowenPath } from '../../../paths/util.mts'

export const BALANCER_SOURCE_ROOT = path.resolve(
  import.meta.dirname,
  '../../..',
)

export type BalancerSourceCache = Map<string, { stamp: string; digest: string }>

async function balancerSourceStamp(location: string): Promise<string> {
  const fs = process.getBuiltinModule('node:fs').promises
  // oxlint-disable-next-line vowen/prefer-exists-sync -- digest metadata
  const info = await fs.lstat(location, { bigint: true })
  if (!info.isFile()) {
    throw new Error(`Balancer source is not a regular file: ${location}`)
  }
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

export async function validateBalancerSource(
  options: { root?: string | undefined } = {},
): Promise<boolean> {
  const { root = BALANCER_SOURCE_ROOT } = {
    __proto__: null,
    ...options,
  } as typeof options
  try {
    const entry = pathToFileURL(
      path.join(root, 'ai', 'balancer', 'proxy.mts'),
    ).href
    const result = await spawn(
      process.execPath,
      ['--input-type=module', '--eval', 'await import(process.argv[1])', entry],
      { stdio: 'ignore', throws: false, timeout: 30_000 },
    )
    return result.code === 0
  } catch {
    return false
  }
}

export async function balancerSourceFingerprint(
  options: {
    cache?: BalancerSourceCache | undefined
    root?: string | undefined
  } = {},
): Promise<string> {
  const { root = BALANCER_SOURCE_ROOT } = {
    __proto__: null,
    ...options,
  } as typeof options
  const fs = process.getBuiltinModule('node:fs').promises
  const hash = process.getBuiltinModule('node:crypto').createHash('sha256')
  const nextCache: BalancerSourceCache = new Map()
  async function fileDigest(location: string): Promise<string> {
    const cached = nextCache.get(location)
    if (cached) {
      return cached.digest
    }
    const stamp = options.cache ? await balancerSourceStamp(location) : ''
    const previous = options.cache?.get(location)
    if (previous && previous.stamp === stamp) {
      nextCache.set(location, previous)
      return previous.digest
    }
    const bytes = await fs.readFile(location)
    if (options.cache && stamp !== (await balancerSourceStamp(location))) {
      throw new Error(`Balancer source changed while reading: ${location}`)
    }
    const digest = process
      .getBuiltinModule('node:crypto')
      .createHash('sha256')
      .update(bytes)
      .digest('hex')
    if (options.cache) {
      nextCache.set(location, { stamp, digest })
    }
    return digest
  }
  let files = 0
  async function visit(directory: string): Promise<void> {
    const entries = await fs.readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (
        ['node_modules', '_dist', 'test', 'tests', 'fixtures'].includes(
          entry.name,
        )
      ) {
        continue
      }
      const location = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(location)
      } else if (
        [
          '.mts',
          '.mjs',
          '.cjs',
          '.js',
          '.json',
          '.jsonc',
          '.yaml',
          '.toml',
        ].includes(path.extname(entry.name))
      ) {
        if (!entry.isFile()) {
          throw new Error(`Balancer source is not a regular file: ${location}`)
        }
        const digest = await fileDigest(location)
        hash
          .update(path.relative(root, location))
          .update('\0')
          .update(digest)
          .update('\0')
        files += 1
      }
    }
  }
  await visit(root)
  if (files === 0) {
    throw new Error(`No balancer source files found at ${root}`)
  }
  const repo = path.resolve(root, '../..')
  await fileDigest(path.join(root, 'ai', 'balancer', 'proxy.mts'))
  await visit(sharedClaudeHooksVowenPath(repo))
  hash
    .update('package.json')
    .update('\0')
    .update(await fileDigest(path.join(repo, 'package.json')))
    .update('\0')
  for (const name of [
    'pnpm-lock.yaml',
    'package-lock.json',
    'bun.lock',
    'yarn.lock',
    'Cargo.lock',
  ]) {
    try {
      const digest = await fileDigest(path.join(repo, name))
      hash.update(name).update('\0').update(digest).update('\0')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }
  }
  if (options.cache) {
    options.cache.clear()
    for (const [location, entry] of nextCache) {
      options.cache.set(location, entry)
    }
  }
  return hash.digest('hex')
}

export type BalancerUpdatePolicy = 'auto' | 'disable' | 'notify'

export function balancerUpdatePolicy(
  env: NodeJS.ProcessEnv = process.env,
): BalancerUpdatePolicy {
  const policy = env['AI_BALANCER_UPDATE']
  return policy === 'auto' || policy === 'disable' ? policy : 'notify'
}
