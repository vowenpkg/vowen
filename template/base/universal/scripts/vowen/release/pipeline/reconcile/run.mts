import { packNpmReleaseAssets } from '../../../registry/npm/release-assets.mts'
import {
  ensureLocalTag,
  pushTagToOrigin,
  verifyRemoteTagCommit,
} from '../../git/reconcile.mts'
import { reconcileGithubRelease } from '../../github/reconcile.mts'

export async function ensureTag(
  pkg: {
    version: string
  },
  options?:
    | {
        commit?: string | undefined
      }
    | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as {
    commit?: string | undefined
  }
  const tagName = `v${pkg.version}`
  if (!(await ensureLocalTag(tagName, opts.commit))) {
    return false
  }
  if (!(await pushTagToOrigin(tagName))) {
    return false
  }

  return true
}

export async function ensureGithubRelease(
  pkg: {
    name: string
    version: string
  },
  options?:
    | {
        packAssets?: (() => Promise<string[]>) | undefined
      }
    | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as {
    packAssets?: (() => Promise<string[]>) | undefined
  }
  return await reconcileGithubRelease({
    packageName: pkg.name,
    version: pkg.version,
    packAssets: opts.packAssets ?? (() => packNpmReleaseAssets(pkg)),
  })
}

export async function verifyReservedTag(
  pkg: { version: string },
  commit: string,
): Promise<boolean> {
  return await verifyRemoteTagCommit(`v${pkg.version}`, commit)
}

export async function ensureTagAndRelease(
  pkg: {
    name: string
    version: string
  },
  options?:
    | {
        commit?: string | undefined
        packAssets?: (() => Promise<string[]>) | undefined
      }
    | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as {
    commit?: string | undefined
    packAssets?: (() => Promise<string[]>) | undefined
  }
  if (!(await ensureTag(pkg, { commit: opts.commit }))) {
    return false
  }
  return await ensureGithubRelease(pkg, { packAssets: opts.packAssets })
}
