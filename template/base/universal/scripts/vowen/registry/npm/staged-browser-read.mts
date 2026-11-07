import { constants, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { safeDelete } from '@fleet/lib-stable/fs/safe'

import { startBrowserTask } from '../../ai/browser/bridge.mts'
import type { BrowserTask } from '../../ai/browser/bridge.mts'
import { resolveNpmBrowserSelection } from '../../npm/browser/selection.mts'
import { logger } from '../shared.mts'
import type { StagedTarball } from './staged-browser-parse.mts'

const MAX_STAGED_TARBALL_BYTES = 256 * 1024 * 1024

function parseStagedTarball(value: unknown): StagedTarball {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('npm staged read returned an invalid tarball entry')
  }
  const entry = value as Record<string, unknown>
  if (
    typeof entry['id'] !== 'string' ||
    typeof entry['packageName'] !== 'string' ||
    typeof entry['version'] !== 'string'
  ) {
    throw new Error('npm staged read returned an incomplete tarball entry')
  }
  return {
    __proto__: null,
    ...(typeof entry['artifactRef'] === 'string'
      ? { artifactRef: entry['artifactRef'] }
      : {}),
    ...(typeof entry['createdAt'] === 'string'
      ? { createdAt: entry['createdAt'] }
      : {}),
    id: entry['id'],
    packageName: entry['packageName'],
    ...(typeof entry['shasum'] === 'string' ? { shasum: entry['shasum'] } : {}),
    ...(typeof entry['tag'] === 'string' ? { tag: entry['tag'] } : {}),
    version: entry['version'],
  } as StagedTarball
}

export function parseStagedRead(result: Record<string, unknown>): {
  scope: string
  tarballs: StagedTarball[]
  total: number
} {
  if (
    result['state'] !== 'ok' ||
    typeof result['scope'] !== 'string' ||
    !Array.isArray(result['tarballs']) ||
    typeof result['total'] !== 'number' ||
    !Number.isSafeInteger(result['total'])
  ) {
    throw new Error(
      `Staged package read failed. Where: npm browser bridge. Saw: ${String(result['state'])}; wanted ok. Fix: complete sign-in and retry.`,
    )
  }
  return {
    __proto__: null,
    scope: result['scope'],
    tarballs: result['tarballs'].map(parseStagedTarball),
    total: result['total'],
  } as { scope: string; tarballs: StagedTarball[]; total: number }
}

async function copyValidatedDownload(
  filename: string,
  bytes: number,
): Promise<string | undefined> {
  if (
    !path.isAbsolute(filename) ||
    bytes <= 0 ||
    bytes > MAX_STAGED_TARBALL_BYTES
  ) {
    return undefined
  }
  // Metadata and symlink identity are security inputs.
  // oxlint-disable-next-line keel/prefer-exists-sync -- metadata required
  const source = await fs.lstat(filename)
  const uid = process.getuid?.()
  if (
    !source.isFile() ||
    source.isSymbolicLink() ||
    source.size !== bytes ||
    (uid !== undefined && source.uid !== uid) ||
    (source.mode & 0o022) !== 0
  ) {
    return undefined
  }
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'socket-staged-tar-'),
  )
  await fs.chmod(directory, 0o700)
  const destination = path.join(directory, 'staged.tgz')
  await fs.copyFile(filename, destination, constants.COPYFILE_EXCL)
  await fs.chmod(destination, 0o600)
  await safeDelete(filename)
  return destination
}

export interface StagedBrowserSession {
  close: () => Promise<void>
  download: (tarball: StagedTarball) => Promise<string | undefined>
  refresh: () => Promise<StagedTarball[]>
  scope: string
  tarballs: StagedTarball[]
}

async function readStagedTask(
  task: BrowserTask,
  packageFilter: string,
): Promise<Record<string, unknown>> {
  let result = await task.action('npm.staged.read', { packageFilter })
  if (result['state'] === 'challenge') {
    const { outcome } = await task.help(
      'Complete npm human verification, then choose Completed.',
    )
    if (outcome !== 'completed') {
      throw new Error(`npm staged read challenge ${outcome}`)
    }
    result = await task.action('npm.staged.read', { packageFilter })
  }
  return result
}

export async function openStagedBrowserSession(
  options?:
    | { account?: string | undefined; packageFilter?: string | undefined }
    | undefined,
): Promise<StagedBrowserSession> {
  const opts = { __proto__: null, ...options } as NonNullable<typeof options>
  const packageFilter = opts.packageFilter ?? ''
  const selection = await resolveNpmBrowserSelection()
  const account = opts.account ?? selection?.account
  if (account !== undefined && !/^[a-z0-9][a-z0-9-]{0,38}$/iu.test(account)) {
    throw new Error(
      'Invalid npm account. Where: staged browser session. Saw an unsupported account name; wanted an npm username. Fix: pass the exact signed-in account.',
    )
  }
  const task = await startBrowserTask({
    ...(selection ? { browserId: selection.browserId } : {}),
    targetUrl: account
      ? `https://www.npmjs.com/settings/${encodeURIComponent(account)}/staged-packages`
      : 'https://www.npmjs.com/',
    taskName: 'npm-staged-artifacts',
  })
  try {
    const payload = parseStagedRead(await readStagedTask(task, packageFilter))
    if (account && payload.scope !== account) {
      throw new Error(
        `Wrong npm account. Where: staged browser session. Saw ${payload.scope}; wanted ${account}. Fix: sign in as the expected account and retry.`,
      )
    }
    logger.log(
      `Browser-read staged: ${payload.tarballs.length} of ${payload.total} staged package(s) for ${payload.scope}.`,
    )
    return {
      __proto__: null,
      close: task.cleanup,
      download: async tarball => {
        if (!tarball.artifactRef) {
          return undefined
        }
        try {
          const result = await task.action('npm.staged.download', {
            artifactRef: tarball.artifactRef,
          })
          if (
            result['state'] !== 'complete' ||
            typeof result['filename'] !== 'string' ||
            typeof result['bytes'] !== 'number'
          ) {
            return undefined
          }
          return await copyValidatedDownload(
            result['filename'],
            result['bytes'],
          )
        } catch (error) {
          logger.warn(
            `Could not read staged tarball for ${tarball.packageName}@${tarball.version} (${errorMessage(error)}).`,
          )
          return undefined
        }
      },
      refresh: async () => {
        const fresh = parseStagedRead(await readStagedTask(task, packageFilter))
        if (fresh.scope !== payload.scope) {
          throw new Error(
            `Wrong npm account. Where: staged browser refresh. Saw ${fresh.scope}; wanted ${payload.scope}. Fix: sign in as the original account and retry.`,
          )
        }
        return fresh.tarballs
      },
      scope: payload.scope,
      tarballs: payload.tarballs,
    } as StagedBrowserSession
  } catch (error) {
    await task.cleanup()
    throw error
  }
}

export function browserStagedRequested(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    argv.includes('--staged-browser') || env['KEEL_STAGED_BROWSER'] === '1'
  )
}
