import {
  detectPublishEcosystems,
  mergePinnedDevDependencies,
  repositoryScripts,
} from './repo-scripts.mts'
import {
  resolvePresetDevDependencies,
  resolvePresetIds,
  resolvePresetSelections,
  resolvePresetSnippets,
} from './presets.mts'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { contents, atomicWrite, json, sha256, stat } from './files.mts'
import { render, renderedFileHashes, select } from './catalog.mts'
import { parseConfig } from './config.mts'
import { resolveRepositoryContext } from './context.mts'
const LOCK = '.vowen/snippets.lock.json'
const CONFIG = '.vowen/config.json'
function validateState(config, lock) {
  parseConfig(config)
  if (
    lock.schemaVersion !== 1 ||
    !lock.files ||
    typeof lock.files !== 'object' ||
    Array.isArray(lock.files)
  ) {
    throw new Error('Unsupported Vowen config or lock')
  }
}
function permissionStatus(root, file, status, readonly) {
  if (!readonly || status !== 'unchanged') {
    return status
  }
  const info = stat(path.join(root, file))
  return info && (info.mode & 0o222) !== 0 ? 'update' : status
}
function fileSha256(precomputedHashes, file, after) {
  return precomputedHashes?.get(file) ?? sha256(after)
}

function readPlanState(root) {
  const configBefore = contents(root, CONFIG)
  const lockBefore = contents(root, LOCK)
  const config =
    configBefore === null
      ? {
          $schema: './config.schema.json',
          schemaVersion: 2,
          snippets: [],
          contexts: [],
        }
      : JSON.parse(configBefore)
  const lock =
    lockBefore === null
      ? { schemaVersion: 1, files: {} }
      : JSON.parse(lockBefore)
  validateState(config, lock)
  return { configBefore, lockBefore, config, lock }
}

function resolvePlanPresets(config, requestedPresets) {
  const combined = [
    ...(Array.isArray(config.presets) ? config.presets : []),
    ...(requestedPresets ?? []),
  ]
  const resolved = combined.length > 0 ? resolvePresetSelections(combined) : []
  return {
    presetIds: resolvePresetIds(resolved),
    presetSnippets: resolvePresetSnippets(resolved),
    presetDevDeps: resolvePresetDevDependencies(resolved),
  }
}

function validatePublishSnippets(root, ids) {
  if (
    ids.includes('workflow/publish-npm') &&
    !detectPublishEcosystems(root).npm
  ) {
    throw new Error(
      'workflow/publish-npm requires at least one publishable package.json (private !== true). Omit workflow/publish-npm for non-npm repositories.',
    )
  }
  if (
    ids.includes('workflow/publish-cargo') &&
    !detectPublishEcosystems(root).cargo
  ) {
    throw new Error(
      'workflow/publish-cargo requires a publishable Cargo.toml (with [package] and without publish = false). Omit workflow/publish-cargo for non-Cargo repositories.',
    )
  }
}

function buildRenderedChanges(root, files, lockFiles) {
  const precomputedHashes = renderedFileHashes(files)
  const changes = []
  const next = { ...lockFiles }
  for (const [file, after] of files) {
    const before = contents(root, file)
    const prior = Object.hasOwn(lockFiles, file)
      ? lockFiles[file]?.sha256
      : undefined
    const conflict =
      before !== null &&
      before !== after &&
      (!prior || sha256(before) !== prior)
    const status = permissionStatus(
      root,
      file,
      conflict ? 'conflict' : changeStatus(before, after),
      true,
    )
    changes.push({
      file,
      before,
      after,
      status,
      readonly: true,
    })
    next[file] = { sha256: fileSha256(precomputedHashes, file, after) }
  }
  return { changes, next }
}

function buildManifestChanges(root, ids, presetDevDeps) {
  if (ids.includes('repository/commands')) {
    return repositoryScripts(root, ids, {
      extraDevDependencies: presetDevDeps,
    }).map(change => ({
      ...change,
      status: changeStatus(change.before, change.after),
    }))
  }
  if (Object.keys(presetDevDeps).length === 0) {
    return []
  }
  const pkgChange = mergePinnedDevDependencies(root, presetDevDeps)
  return pkgChange
    ? [
        {
          ...pkgChange,
          status: changeStatus(pkgChange.before, pkgChange.after),
        },
      ]
    : []
}

function buildMetadataChanges(
  root,
  configBefore,
  nextConfig,
  lockBefore,
  sources,
  next,
) {
  const pairs = [
    [CONFIG, configBefore, json(nextConfig), false],
    [LOCK, lockBefore, json({ schemaVersion: 1, sources, files: next }), true],
  ] as const
  return pairs.map(([file, before, after, readonly]) => ({
    file,
    before,
    after,
    status: permissionStatus(root, file, changeStatus(before, after), readonly),
    ...(readonly ? { readonly: true } : {}),
  }))
}

export function plan(
  root,
  requested = [],
  options: { presets?: string[] } = {},
) {
  root = realpathSync(root)
  const { configBefore, lockBefore, config, lock } = readPlanState(root)
  const { presetIds, presetSnippets, presetDevDeps } = resolvePlanPresets(
    config,
    options.presets,
  )
  const ids = select([...config.snippets, ...presetSnippets, ...requested]).map(
    entry => entry.id,
  )
  validatePublishSnippets(root, ids)
  const repositoryContext = resolveRepositoryContext({
    ...config,
    snippets: ids,
  })
  const { files, sources } = render(ids, repositoryContext)
  const { changes, next } = buildRenderedChanges(root, files, lock.files)
  changes.push(...buildManifestChanges(root, ids, presetDevDeps))
  const nextConfig = {
    ...config,
    snippets: ids,
    ...(presetIds.length > 0 ? { presets: presetIds } : {}),
  }
  changes.push(
    ...buildMetadataChanges(
      root,
      configBefore,
      nextConfig,
      lockBefore,
      sources,
      next,
    ),
  )
  return {
    schemaVersion: 1,
    root,
    snippets: ids,
    ...(presetIds.length > 0 ? { presets: presetIds } : {}),
    changes,
  }
}
export function apply(proposal) {
  if (proposal.changes.some(change => change.status === 'conflict')) {
    throw new Error(
      'Local edits conflict with generated files; move them aside or restore the recorded version before applying.',
    )
  }
  // Preflight the entire write set before creating any files.
  for (const change of proposal.changes) {
    if (contents(proposal.root, change.file) !== change.before) {
      throw new Error(`File changed since preview: ${change.file}`)
    }
  }
  const written = []
  for (const change of proposal.changes) {
    if (change.status === 'unchanged') {
      continue
    }
    atomicWrite(
      proposal.root,
      change.file,
      change.after,
      change.readonly ? 0o444 : undefined,
    )
    written.push(change.file)
  }
  return written
}
export function summary(proposal) {
  return {
    ...proposal,
    changes: proposal.changes.map(change => ({
      file: change.file,
      status: change.status,
      sha256: sha256(change.after),
      bytes: Buffer.byteLength(change.after),
    })),
  }
}

function changeStatus(before, after) {
  return before === after ? 'unchanged' : before === null ? 'create' : 'update'
}
