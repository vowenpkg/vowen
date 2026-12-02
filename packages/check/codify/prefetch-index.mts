/**
 * @file Prefetched repo-file-index runner helper for code-is-law section
 *   checks.
 */

import {
  isCleanBlobCacheDisabled,
  loadCleanBlobCacheAsync,
  loadScriptCatalogCacheAsync,
  loadSkillsCacheAsync,
  selectHotFilesToPrewarm,
} from './blob-cache.mts'
import {
  buildRepoFileIndexAsync,
  getActiveRepoFileIndex,
  prefetchGitDirtyFilesAsync,
  prefetchGitGrepAsync,
  prewarmTextCacheAsync,
  withRepoFileIndexAsync,
} from './shared.mts'
import type { RepoFileIndex } from './shared.mts'

export const RUNNER_DIRTY_ROOTS = [
  'test',
  'src',
  'scripts',
  'packages',
  'template',
  'agents',
  'docs',
  '.vowen/scripts',
] as const

export async function withPrefetchedRepoIndexAsync<T>(
  rootDir: string,
  includeCatalogCache: boolean,
  fn: (index: RepoFileIndex, ready: Promise<void>) => T | Promise<T>,
): Promise<T> {
  const existingIndex = getActiveRepoFileIndex(rootDir)
  if (existingIndex) {
    return await fn(existingIndex, Promise.resolve())
  }
  const cacheDisabled = isCleanBlobCacheDisabled()
  const indexPromise = buildRepoFileIndexAsync(rootDir, cacheDisabled)
  const grepCache = new Map<string, ReadonlySet<string> | null>()
  const dirtyPromise = cacheDisabled
    ? Promise.resolve(null)
    : prefetchGitDirtyFilesAsync(rootDir, RUNNER_DIRTY_ROOTS)
  const blobsPromise = cacheDisabled
    ? Promise.resolve(undefined)
    : loadCleanBlobCacheAsync(rootDir)
  const skillsPromise = cacheDisabled
    ? Promise.resolve(undefined)
    : loadSkillsCacheAsync(rootDir)
  const catalogPromise =
    cacheDisabled || !includeCatalogCache
      ? Promise.resolve(undefined)
      : loadScriptCatalogCacheAsync(rootDir)
  const launchGreps = (blobs: Awaited<typeof blobsPromise>): Promise<unknown> =>
    Promise.all([
      (blobs?.scopes.get('test-hygiene')?.size ?? 0) === 0
        ? prefetchGitGrepAsync(
            rootDir,
            ['debugger', '.only'],
            ['test', 'src', 'scripts', 'packages/check'],
            grepCache,
          )
        : Promise.resolve(),
      (blobs?.scopes.get('template-hygiene')?.size ?? 0) === 0
        ? prefetchGitGrepAsync(
            rootDir,
            ['<<<<<<< ', '>>>>>>> ', '/Users/', '/home/'],
            ['template'],
            grepCache,
          )
        : Promise.resolve(),
    ])
  const earlyGrepPromise = includeCatalogCache
    ? undefined
    : blobsPromise.then(launchGreps)
  return await withRepoFileIndexAsync(
    rootDir,
    async index => {
      const [dirtyFiles, preloadedBlobs, preloadedSkills, preloadedCatalog] =
        await Promise.all([
          dirtyPromise,
          blobsPromise,
          skillsPromise,
          catalogPromise,
        ])
      if (dirtyFiles !== null) {
        index.dirtyFiles = dirtyFiles
      }
      if (preloadedBlobs) {
        index.cleanBlobs = preloadedBlobs
      }
      if (preloadedSkills) {
        index.skillsCache = preloadedSkills
      }
      if (preloadedCatalog) {
        index.scriptCatalogCache = preloadedCatalog
      }
      const ready = Promise.all([
        prewarmTextCacheAsync(index, selectHotFilesToPrewarm(index)),
        earlyGrepPromise ?? launchGreps(preloadedBlobs),
      ]).then(() => {
        for (const [k, v] of grepCache) {
          index.grepCache.set(k, v)
        }
      })
      return await fn(index, ready)
    },
    indexPromise,
  )
}
