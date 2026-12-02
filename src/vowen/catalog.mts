import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, statSync } from 'node:fs'
import { contents, readJson, sha256 } from './files.mts'

const RENDERED_FILE_HASHES = new WeakMap()
let catalogCache
let contractsCache
let contextAssetsCache
let agentAssetsCache

export function renderedFileHashes(files) {
  return RENDERED_FILE_HASHES.get(files)
}

function getCachedCatalog() {
  const manifestPath = path.join(ROOT, 'manifest.json')
  const lifecyclePath = path.join(ROOT, 'lifecycle.json')
  const manifestMtime = statSync(manifestPath).mtimeMs
  const lifecycleMtime = statSync(lifecyclePath).mtimeMs
  if (
    catalogCache &&
    catalogCache.manifestMtime === manifestMtime &&
    catalogCache.lifecycleMtime === lifecycleMtime
  ) {
    return catalogCache
  }
  const entries = mapCatalog(readJson(manifestPath), readJson(lifecyclePath))
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  catalogCache = { manifestMtime, lifecycleMtime, entries, byId }
  return catalogCache
}

function getCachedContractsByEntry() {
  const fixturesPath = path.join(SOURCE, 'packages/check/quality/fixtures.json')
  const mtime = statSync(fixturesPath).mtimeMs
  if (contractsCache && contractsCache.mtime === mtime) {
    return contractsCache.byEntry
  }
  const contracts = readJson(fixturesPath)
  const byEntry = new Map()
  for (const contract of contracts) {
    const list = byEntry.get(contract.entry)
    if (list) {
      list.push(contract)
    } else {
      byEntry.set(contract.entry, [contract])
    }
  }
  contractsCache = { mtime, byEntry }
  return byEntry
}

function findSourceRoot(start) {
  let directory = start
  while (true) {
    if (existsSync(path.join(directory, 'src/vowen/catalog/manifest.json'))) {
      return directory
    }
    const parent = path.dirname(directory)
    if (parent === directory) {
      throw new Error('Cannot locate Vowen catalog resources')
    }
    directory = parent
  }
}

export const SOURCE = findSourceRoot(
  path.dirname(fileURLToPath(import.meta.url)),
)
export const DISTRIBUTION =
  path.basename(SOURCE) === 'dist' ? SOURCE : path.join(SOURCE, 'dist')
const ROOT = path.join(SOURCE, 'src/vowen/catalog')
const CONFIG_SCHEMA_SOURCE =
  path.basename(SOURCE) === 'dist'
    ? 'config.schema.json'
    : 'src/vowen/config.schema.json'
export function configSchema() {
  const text = contents(SOURCE, CONFIG_SCHEMA_SOURCE)
  if (text === null) {
    throw new Error('Missing Vowen config schema')
  }
  return text
}
function publicTarget(target) {
  return target
    .replace(/^scripts\/vowen\/utilities\//, '.vowen/scripts/lib/')
    .replace(/^scripts\/vowen\//, '.vowen/scripts/')
    .replace(/^scripts\/utilities\//, '.vowen/scripts/lib/')
    .replace(/^\.config\/vowen\//, '.config/')
}
export function addContextFiles(
  files,
  sources,
  repositoryContext,
  readInventory = () =>
    JSON.parse(contents(SOURCE, 'src/vowen/catalog/inventory.json') ?? 'null'),
) {
  if (!repositoryContext) {
    return
  }
  const inventory = readInventory()
  if (!inventory) {
    throw new Error('Missing catalog inventory')
  }
  const outputs = []
  for (const asset of inventory.contextAssets.universal) {
    outputs.push({ contextPath: '.', asset })
  }
  for (const context of repositoryContext.contexts) {
    for (const asset of inventory.contextAssets.profiles[context.profile] ||
      []) {
      outputs.push({ contextPath: context.path, asset })
    }
  }
  const hashes = {}
  for (const { contextPath, asset } of outputs) {
    const target =
      contextPath === '.'
        ? asset.target
        : path.posix.join(contextPath, asset.target)
    const text = readCatalogSource(asset.source)
    if (text === null) {
      throw new Error(`Missing context asset source: ${asset.source}`)
    }
    if (files.has(target) && files.get(target) !== text) {
      throw new Error(`Conflicting context outputs: ${target}`)
    }
    files.set(target, text)
    const digest = sha256(text)
    hashes[`${contextPath}:${asset.source}`] = digest
    RENDERED_FILE_HASHES.get(files)?.set(target, digest)
  }
  if (Object.keys(hashes).length) {
    sources['repository-context'] = hashes
  }
}

export function mapCatalog(manifest, lifecycle, { status } = {}) {
  if (manifest.schemaVersion !== 1) {
    throw new Error('Unsupported catalog version')
  }
  return manifest.entries
    .map(entry => ({
      ...entry,
      ...lifecycle.entries[entry.id],
      files: Object.fromEntries(
        Object.entries(entry.files || {}).map(([source, target]) => [
          source,
          publicTarget(target),
        ]),
      ),
    }))
    .filter(entry => !status || entry.status === status)
}
export function catalog({ status } = {}) {
  const { entries } = getCachedCatalog()
  return status
    ? entries.filter(entry => entry.status === status)
    : entries.slice()
}
export function contextAssets() {
  const inventoryPath = path.join(SOURCE, 'src/vowen/catalog/inventory.json')
  const mtime = statSync(inventoryPath).mtimeMs
  if (contextAssetsCache && contextAssetsCache.mtime === mtime) {
    return contextAssetsCache.entries.slice()
  }
  const inventory = readJson(inventoryPath)
  const entries = [
    ...inventory.contextAssets.universal.map(asset => ({
      id: `context/universal/${asset.target}`,
      profile: 'universal',
      kind: 'setting',
      applicability: 'Declared as a universal context setting',
      readOnly: true,
      ...asset,
    })),
    ...Object.entries(inventory.contextAssets.profiles).flatMap(
      ([profile, assets]) =>
        assets.map(asset => ({
          id: `context/${profile}/${asset.target}`,
          profile,
          kind: 'setting',
          applicability: `Declared for the ${profile} context profile`,
          readOnly: true,
          ...asset,
        })),
    ),
  ].toSorted((a, b) => a.id.localeCompare(b.id))
  contextAssetsCache = { mtime, entries }
  return entries.slice()
}
export function mapAgentAssets(manifest) {
  if (manifest.schemaVersion !== 1) {
    throw new Error('Unsupported agent asset catalog version')
  }
  const byId = new Map(manifest.assets.map(asset => [asset.id, asset]))
  function supportFiles(asset, seen = new Set()) {
    if (seen.has(asset.id)) {
      return []
    }
    seen.add(asset.id)
    return [
      ...(asset.files || []).map(file => `packages/ai/catalog/${file}`),
      ...(asset.dependencies || []).flatMap(id => {
        const dependency = byId.get(id)
        return dependency ? supportFiles(dependency, seen) : []
      }),
    ]
  }
  return manifest.assets
    .map(asset => ({
      ...asset,
      source: `packages/ai/catalog/${asset.source}`,
      sourcePath: `packages/ai/catalog/${asset.source}`,
      supportPaths: (asset.supportPaths || []).map(
        supportPath => `packages/ai/catalog/${supportPath}`,
      ),
      supportFiles: [...new Set(supportFiles(asset))].toSorted(),
    }))
    .toSorted((a, b) => a.id.localeCompare(b.id))
}
export function agentAssets() {
  const manifestPath = path.join(SOURCE, 'packages/ai/catalog/manifest.json')
  const mtime = statSync(manifestPath).mtimeMs
  if (agentAssetsCache && agentAssetsCache.mtime === mtime) {
    return agentAssetsCache.entries.slice()
  }
  const entries = mapAgentAssets(readJson(manifestPath))
  agentAssetsCache = { mtime, entries }
  return entries.slice()
}
export function select(ids) {
  const { byId } = getCachedCatalog()
  const selected = new Map()
  function add(id) {
    if (selected.has(id)) {
      return
    }
    const entry = byId.get(id)
    if (!entry) {
      throw new Error(`Unknown snippet: ${id}`)
    }
    selected.set(id, entry)
    for (const dependency of entry.dependencies || []) {
      add(dependency)
    }
  }
  for (let i = 0, { length } = ids; i < length; i += 1) {
    add(ids[i])
  }
  return [...selected.values()].toSorted((a, b) => a.id.localeCompare(b.id))
}

function addContextFile(files, entries, repositoryContext) {
  if (!entries.length && !repositoryContext?.contexts.length) {
    return
  }
  files.set(
    '.vowen/context.json',
    JSON.stringify(
      {
        schemaVersion: 2,
        ...(repositoryContext ? { repository: repositoryContext } : {}),
        entries,
      },
      null,
      2,
    ) + '\n',
  )
}

export function readCatalogSource(source) {
  if (
    source.startsWith('packages/') ||
    source.startsWith('src/') ||
    source.startsWith('template/') ||
    source.startsWith('scripts/') ||
    source.startsWith('bundles/')
  ) {
    return contents(SOURCE, source) ?? contents(ROOT, source)
  }
  return contents(ROOT, source) ?? contents(SOURCE, source)
}

function renderEntryFiles(entry, files, fileHashes, hashes) {
  for (const [source, catalogTarget] of Object.entries(entry.files)) {
    const target = publicTarget(catalogTarget)
    const text = readCatalogSource(source)
    if (text === null) {
      throw new Error(`Missing catalog source: ${source}`)
    }
    if (files.has(target) && files.get(target) !== text) {
      throw new Error(`Conflicting snippet outputs: ${target}`)
    }
    files.set(target, text)
    const digest = sha256(text)
    hashes[source] = digest
    fileHashes.set(target, digest)
  }
}

export function render(ids, repositoryContext) {
  const files = new Map()
  const fileHashes = new Map()
  RENDERED_FILE_HASHES.set(files, fileHashes)
  const sources = {}
  const schema = contents(SOURCE, CONFIG_SCHEMA_SOURCE)
  if (schema !== null) {
    files.set('.vowen/config.schema.json', schema)
    const schemaHash = sha256(schema)
    fileHashes.set('.vowen/config.schema.json', schemaHash)
    sources['vowen-config-schema'] = {
      [CONFIG_SCHEMA_SOURCE]: schemaHash,
    }
  } else if (path.basename(SOURCE) === 'dist') {
    throw new Error('Missing Vowen config schema')
  }
  const hooks = []
  const contractsByEntry = getCachedContractsByEntry()
  const context = []
  for (const entry of select(ids)) {
    const hashes = {}
    renderEntryFiles(entry, files, fileHashes, hashes)
    if (entry.hook) {
      if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(entry.hook)) {
        throw new Error('Invalid hook name')
      }
      const text = readCatalogSource(entry.source)
      if (text === null) {
        throw new Error(`Missing hook: ${entry.source}`)
      }
      hooks.push({ name: entry.hook, text })
      hashes[entry.source] = sha256(text)
    }
    const entryContracts = contractsByEntry.get(entry.id) || []
    for (const contract of entryContracts) {
      const source = contract.source.replace(/^catalog\//, '')
      const target = entry.files[source]
      if (!target) {
        throw new Error(`Missing consumer source for ${contract.id}`)
      }
      const testFile = `.vowen/tests/${contract.id}.test.mts`
      const relative = path.posix.relative(path.posix.dirname(testFile), target)
      const importPath = /^\.{1,2}\//.test(relative)
        ? relative
        : './' + relative
      files.set(
        testFile,
        contract.testTemplate.replace(
          "'VOWEN_SOURCE'",
          () =>
            "'" +
            importPath.replaceAll('\\', '\\\\').replaceAll("'", "\\'") +
            "'",
        ),
      )
      hashes['quality/' + contract.id] = sha256(
        JSON.stringify(contract.fixtures),
      )
    }
    context.push({
      id: entry.id,
      status: entry.status,
      readiness: entry.readiness,
      tests: entryContracts.map(c => `.vowen/tests/${c.id}.test.mts`),
      context:
        'Review the receiving runtime, module format, path roots, side effects and dependency closure. Active means retained, not universally compatible. Original source and notices are preserved.',
    })
    sources[entry.id] = hashes
  }
  addContextFiles(files, sources, repositoryContext)
  if (hooks.length) {
    const dispatch =
      '// Copied by Vowen. Tailor these hooks in this project.\n' +
      contents(SOURCE, 'packages/pasta/src/run-check.cjs') +
      '\n' +
      hooks.map(h => h.text).join('\n') +
      '\n' +
      contents(SOURCE, 'packages/check/git/hooks/dispatcher.cjs').replace(
        'VOWEN_HANDLERS',
        hooks.map(h => h.name).join(', '),
      )
    files.set('.vowen/scripts/hooks/dispatch.cjs', dispatch)
    sources['hook-dispatcher'] = {
      'packages/check/git/hooks/dispatcher.cjs': sha256(
        contents(SOURCE, 'packages/check/git/hooks/dispatcher.cjs'),
      ),
    }
  }
  addContextFile(files, context, repositoryContext)
  return { files, sources }
}
