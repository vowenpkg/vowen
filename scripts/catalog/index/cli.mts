import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { select } from '../../../src/vowen/catalog.mts'
import { isMainModule } from '../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/main/run.mts'

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)

function walk(directory) {
  return readdirSync(path.join(root, directory), {
    withFileTypes: true,
  }).flatMap(entry => {
    const file = directory + '/' + entry.name
    if (entry.isDirectory()) {
      return walk(file)
    }
    // Source-only convenience symlinks must never become consumer dependencies.
    return entry.isFile() ? [file] : []
  })
}

export function indexPrimCatalogCli(): number {
  const catalog = path.join(root, 'src/vowen/catalog')
  const manifestFile = path.resolve(
    process.env.VOWEN_CATALOG_MANIFEST || path.join(catalog, 'manifest.json'),
  )
  const manifestRaw = readFileSync(manifestFile, 'utf8')
  const manifest = JSON.parse(manifestRaw)
  const archive = JSON.parse(
    readFileSync(path.join(root, 'packages/prim/archive.json'), 'utf8'),
  )
  const files = {}
  const sourceFiles = walk('packages/prim')
  const sourceFileSet = new Set(sourceFiles)
  if (
    archive.schemaVersion !== 1 ||
    archive.status !== 'archived' ||
    !Array.isArray(archive.files)
  ) {
    throw new Error('Unsupported primordial integration archive declaration')
  }
  const archivedFiles = new Set(
    archive.files.map(file => 'packages/prim/' + file),
  )
  for (const file of archivedFiles) {
    if (!sourceFileSet.has(file)) {
      throw new Error('Archived primordial reference is missing: ' + file)
    }
  }
  for (const file of [
    'packages/prim/README.md',
    'packages/prim/LICENSE',
    'packages/prim/archive.json',
  ]) {
    files[file] = '.vowen/scripts/cli/prim/' + path.posix.basename(file)
  }
  const bundleFiles = [
    ['bin/prim.mts', '.vowen/scripts/cli/prim/bin/prim.mts'],
    ['src/index.mts', '.vowen/scripts/cli/prim/src/index.mts'],
    ['acorn-wasm.cjs', '.vowen/scripts/cli/prim/acorn-wasm.cjs'],
    ['acorn.wasm.base64', '.vowen/scripts/cli/prim/acorn.wasm.base64'],
    ['dependencies.json', '.vowen/scripts/cli/prim/dependencies.json'],
    ['licenses/diff.LICENSE', '.vowen/scripts/cli/prim/licenses/diff.LICENSE'],
    [
      'licenses/optique.LICENSE',
      '.vowen/scripts/cli/prim/licenses/optique.LICENSE',
    ],
  ]
  for (const [built, target] of bundleFiles) {
    const source = 'packages/prim/build/' + built
    if (!sourceFileSet.has(source)) {
      throw new Error(
        `Prim bundle output is missing: ${source}; run pnpm build:prim`,
      )
    }
    files[source] = target
  }
  for (const file of sourceFiles.filter(candidate =>
    candidate.startsWith('packages/prim/build/chunks/'),
  )) {
    files[file] = '.vowen/scripts/cli/prim/' + file.split('/build/')[1]
  }
  for (const entry of select([
    'utility/paths/normalize',
    'utility/paths/predicates',
    'utility/stdio/stdout',
    'utility/stdio/stderr',
    'utility/json/format',
  ])) {
    for (const [source, target] of Object.entries(entry.files)) {
      const relative = target.split('/lib/')[1]
      if (!relative) {
        throw new Error(
          'CLI dependency lacks a local library target: ' + source,
        )
      }
      files[source] = '.vowen/scripts/lib/' + relative
    }
  }
  files['packages/pasta/src/safe-delete.mts'] =
    '.vowen/scripts/cli/prim/lib/safe-delete.mts'
  const ids = ['cli/prim', 'lint/primordials', 'transform/primordials']
  manifest.entries = manifest.entries.filter(entry => !ids.includes(entry.id))
  manifest.entries.push({
    id: 'cli/prim',
    kind: 'cli',
    description:
      'Audit and migrate built-in calls to project-local primordial helpers with reviewed rewrite previews',
    files,
  })
  manifest.entries.push(
    {
      id: 'lint/primordials',
      kind: 'lint',
      description:
        'Structural primordial constructor-alias diagnostics through the copied Vowen CLI',
      dependencies: ['cli/prim'],
      files: {},
    },
    {
      id: 'transform/primordials',
      kind: 'transform',
      description:
        'Explicitly selected AST primordial rewrites and a tested Rolldown adapter using copied local helper leaves',
      dependencies: ['cli/prim'],
      files: {},
    },
  )
  const nextManifestRaw = JSON.stringify(manifest, null, 2) + '\n'
  if (nextManifestRaw !== manifestRaw) {
    writeFileSync(manifestFile, nextManifestRaw)
  }
  console.log(
    'Indexed primordial CLI with ' + Object.keys(files).length + ' local files',
  )
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Index built Prim CLI artifacts into src/vowen/catalog/manifest.json',
  help: 'Usage: node scripts/catalog/index/cli.mts [--json]',
  json: 'result',
  intents: ['index prim catalog manifest', 'update primordial cli manifest'],
}

if (isMainModule(import.meta.url)) {
  runMain(indexPrimCatalogCli, SCRIPT_META)
}
