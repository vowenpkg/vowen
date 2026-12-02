/**
 * @file Hot-file selection for prewarming the code-is-law text cache based on
 *   available clean-blob and skills caches.
 */

import type { RepoFileIndex } from './shared.mts'

function isCacheDisabled(): boolean {
  const raw = process.env.VOWEN_NO_CACHE
  return raw === '1' || raw === 'true'
}

function isCleanBlob(
  index: RepoFileIndex,
  scope: string,
  relFile: string,
): boolean {
  if (isCacheDisabled()) {
    return false
  }
  const oid = index.gitSnapshot?.blobOids?.get(relFile)
  if (!oid || !index.dirtyFiles || index.dirtyFiles.has(relFile)) {
    return false
  }
  return index.cleanBlobs?.scopes.get(scope)?.has(oid) === true
}

export function selectHotFilesToPrewarm(index: RepoFileIndex): string[] {
  const hot: string[] = []
  for (const rootFile of [
    'package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    '.gitmodules',
  ]) {
    if (index.fileSet.has(rootFile)) hot.push(rootFile)
  }
  for (const item of index.dirChildren.get('') ?? []) {
    if (item.base.startsWith('tsconfig') && item.base.endsWith('.json'))
      hot.push(item.rel)
  }
  const hasWarmSourceCache = Boolean(
    index.cleanBlobs?.scopes.get('text-hygiene')?.size && index.dirtyFiles,
  )
  const hasWarmPublicCache = Boolean(
    index.cleanBlobs?.scopes.get('public-surface')?.size && index.dirtyFiles,
  )
  for (const topDir of ['src', 'scripts', 'agents', '.github']) {
    for (const item of index.byTopDir.get(topDir) ?? []) {
      if (!/\.(?:mts|mjs|ts|js|md|yml|yaml|json)$/u.test(item.base)) continue
      if (
        topDir === 'agents' &&
        hasWarmPublicCache &&
        isCleanBlob(index, 'public-surface', item.rel)
      )
        continue
      if (
        hasWarmSourceCache &&
        topDir !== '.github' &&
        topDir !== 'agents' &&
        isCleanBlob(index, 'text-hygiene', item.rel)
      )
        continue
      hot.push(item.rel)
    }
  }
  const hasWarmSkillsCache = Boolean(
    index.skillsCache?.entries.size && index.dirtyFiles,
  )
  for (const rel of index.byBase.get('package.json') ?? []) {
    if (rel.startsWith('packages/') && rel.indexOf('/', 9) === rel.length - 13)
      hot.push(rel)
  }
  for (const rel of index.byBase.get('SKILL.md') ?? []) {
    if (!rel.startsWith('packages/ai/catalog/skills/')) continue
    const oid =
      hasWarmSkillsCache && !index.dirtyFiles!.has(rel)
        ? index.gitSnapshot?.blobOids?.get(rel)
        : undefined
    if (!oid || !index.skillsCache!.entries.has(oid)) hot.push(rel)
  }
  for (const item of index.bySubDir.get('packages/check') ?? []) {
    if (
      /\.(?:mts|mjs|ts|js|json|md)$/u.test(item.base) &&
      !(hasWarmSourceCache && isCleanBlob(index, 'text-hygiene', item.rel))
    ) {
      hot.push(item.rel)
    }
  }
  const hasWarmProseCache = Boolean(
    index.cleanBlobs?.scopes.get('prose-recipes:6')?.size && index.dirtyFiles,
  )
  if (!hasWarmProseCache) {
    for (const item of index.bySubDir.get('packages/ai') ?? []) {
      if (
        item.base.endsWith('.md') &&
        item.base !== 'SKILL.md' &&
        item.rel.startsWith('packages/ai/catalog/skills/')
      ) {
        hot.push(item.rel)
      }
    }
  }
  if (!hasWarmPublicCache) {
    if (index.fileSet.has('README.md')) hot.push('README.md')
    for (const item of index.byTopDir.get('docs') ?? []) {
      if (item.base.endsWith('.md')) hot.push(item.rel)
    }
    for (const item of index.bySubDir.get('.config/rolldown') ?? []) {
      if (item.base.endsWith('.mts') || item.base.endsWith('.mjs'))
        hot.push(item.rel)
    }
    for (const item of index.byTopDir.get('bundles') ?? []) {
      if (item.base === 'bundle.json') hot.push(item.rel)
    }
  }
  const hasWarmTemplateCache = Boolean(
    index.cleanBlobs?.scopes.get('template-hygiene')?.size && index.dirtyFiles,
  )
  for (const item of index.byTopDir.get('template') ?? []) {
    if (
      item.base.endsWith('.json') &&
      !(
        hasWarmTemplateCache && isCleanBlob(index, 'template-hygiene', item.rel)
      )
    ) {
      hot.push(item.rel)
    }
  }
  return hot
}
