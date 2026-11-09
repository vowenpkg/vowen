import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { contents, readJson, sha256 } from './files.mjs'

function findSourceRoot(start) {
  let directory = start
  while (true) {
    if (existsSync(path.join(directory, 'catalog/manifest.json'))) {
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
const ROOT = path.join(SOURCE, 'catalog')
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
  return target.replace(/^scripts\/vowen\/utilities\//, 'scripts/vowen/lib/')
}
function addContextFiles(files, sources, repositoryContext) {
  if (!repositoryContext) {
    return
  }
  const inventoryText = contents(SOURCE, 'template/inventory.json')
  if (inventoryText === null) {
    throw new Error('Missing template inventory')
  }
  const inventory = JSON.parse(inventoryText)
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
    const text = contents(ROOT, asset.source)
    if (text === null) {
      throw new Error(`Missing context asset source: ${asset.source}`)
    }
    if (files.has(target) && files.get(target) !== text) {
      throw new Error(`Conflicting context outputs: ${target}`)
    }
    files.set(target, text)
    hashes[`${contextPath}:${asset.source}`] = sha256(text)
  }
  if (Object.keys(hashes).length) {
    sources['repository-context'] = hashes
  }
}

export function catalog({ status } = {}) {
  const manifest = readJson(path.join(ROOT, 'manifest.json'))
  if (manifest.schemaVersion !== 1) {
    throw new Error('Unsupported catalog version')
  }
  const lifecycle = readJson(path.join(ROOT, 'lifecycle.json'))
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
export function select(ids) {
  const entries = catalog()
  const selected = new Map()
  function add(id) {
    if (selected.has(id)) {
      return
    }
    const entry = entries.find(item => item.id === id)
    if (!entry) {
      throw new Error(`Unknown snippet: ${id}`)
    }
    selected.set(id, entry)
    for (const dependency of entry.dependencies || []) {
      add(dependency)
    }
  }
  ids.forEach(add)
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

export function render(ids, repositoryContext) {
  const files = new Map()
  const sources = {}
  const schema = contents(SOURCE, CONFIG_SCHEMA_SOURCE)
  if (schema !== null) {
    files.set('.vowen/config.schema.json', schema)
    sources['vowen-config-schema'] = {
      [CONFIG_SCHEMA_SOURCE]: sha256(schema),
    }
  } else if (path.basename(SOURCE) === 'dist') {
    throw new Error('Missing Vowen config schema')
  }
  const hooks = []
  const contracts = readJson(path.join(ROOT, 'quality/fixtures.json'))
  const context = []
  for (const entry of select(ids)) {
    const hashes = {}
    for (const [source, catalogTarget] of Object.entries(entry.files)) {
      const target = publicTarget(catalogTarget)
      const text = contents(ROOT, source)
      if (text === null) {
        throw new Error(`Missing catalog source: ${source}`)
      }
      if (files.has(target) && files.get(target) !== text) {
        throw new Error(`Conflicting snippet outputs: ${target}`)
      }
      files.set(target, text)
      hashes[source] = sha256(text)
    }
    if (entry.hook) {
      if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(entry.hook)) {
        throw new Error('Invalid hook name')
      }
      const text = contents(ROOT, entry.source)
      if (text === null) {
        throw new Error(`Missing hook: ${entry.source}`)
      }
      hooks.push({ name: entry.hook, text })
      hashes[entry.source] = sha256(text)
    }
    for (const contract of contracts.filter(c => c.entry === entry.id)) {
      const source = contract.source.replace(/^catalog\//, '')
      const target = entry.files[source]
      if (!target) {
        throw new Error(`Missing consumer source for ${contract.id}`)
      }
      const testFile = `.vowen/tests/${contract.id}.test.mts`
      const relative = path.posix.relative(path.posix.dirname(testFile), target)
      const importPath = relative.startsWith('.') ? relative : './' + relative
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
      tests: contracts
        .filter(c => c.entry === entry.id)
        .map(c => `.vowen/tests/${c.id}.test.mts`),
      context:
        'Review the receiving runtime, module format, path roots, side effects and dependency closure. Active means retained, not universally compatible. Original source and notices are preserved.',
    })
    sources[entry.id] = hashes
  }
  addContextFiles(files, sources, repositoryContext)
  if (hooks.length) {
    const dispatch =
      '// Copied by Vowen. Tailor these hooks in this project.\n' +
      contents(ROOT, 'utilities/run-check.cjs') +
      '\n' +
      hooks.map(h => h.text).join('\n') +
      '\n' +
      contents(ROOT, 'hooks/dispatcher.cjs').replace(
        'VOWEN_HANDLERS',
        hooks.map(h => h.name).join(', '),
      )
    files.set('scripts/vowen/hooks/dispatch.cjs', dispatch)
    sources['hook-dispatcher'] = {
      'hooks/dispatcher.cjs': sha256(contents(ROOT, 'hooks/dispatcher.cjs')),
    }
  }
  addContextFile(files, context, repositoryContext)
  return { files, sources }
}
