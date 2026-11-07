import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { select } from '../../src/vowen/catalog.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const catalog = path.join(root, 'catalog')
const manifestFile = path.join(catalog, 'manifest.json')
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
const archive = JSON.parse(
  readFileSync(path.join(catalog, 'cli/prim/archive.json'), 'utf8'),
)
function walk(directory) {
  return readdirSync(path.join(catalog, directory), {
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
const files = {}
const sourceFiles = walk('cli/prim')
if (
  archive.schemaVersion !== 1 ||
  archive.status !== 'archived' ||
  !Array.isArray(archive.files)
) {
  throw new Error('Unsupported primordial integration archive declaration')
}
const archivedFiles = new Set(archive.files.map(file => 'cli/prim/' + file))
for (const file of archivedFiles) {
  if (!sourceFiles.includes(file)) {
    throw new Error('Archived primordial reference is missing: ' + file)
  }
}
for (const file of [
  'cli/prim/README.md',
  'cli/prim/LICENSE',
  'cli/prim/archive.json',
]) {
  files[file] = 'scripts/vowen/cli/prim/' + path.posix.basename(file)
}
const bundleFiles = [
  ['bin/prim.mjs', 'scripts/vowen/cli/prim/bin/prim.mjs'],
  ['src/index.mjs', 'scripts/vowen/cli/prim/src/index.mjs'],
  ['acorn-wasm.cjs', 'scripts/vowen/cli/prim/acorn-wasm.cjs'],
  ['acorn.wasm.base64', 'scripts/vowen/cli/prim/acorn.wasm.base64'],
  ['dependencies.json', 'scripts/vowen/cli/prim/dependencies.json'],
  ['licenses/diff.LICENSE', 'scripts/vowen/cli/prim/licenses/diff.LICENSE'],
  [
    'licenses/optique.LICENSE',
    'scripts/vowen/cli/prim/licenses/optique.LICENSE',
  ],
]
for (const [built, target] of bundleFiles) {
  const source = 'cli/prim/build/' + built
  if (!sourceFiles.includes(source)) {
    throw new Error(
      `Prim bundle output is missing: ${source}; run pnpm build:prim`,
    )
  }
  files[source] = target
}
for (const file of sourceFiles.filter(candidate =>
  candidate.startsWith('cli/prim/build/chunks/'),
)) {
  files[file] = 'scripts/vowen/cli/prim/' + file.split('/build/')[1]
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
      throw new Error('CLI dependency lacks a local library target: ' + source)
    }
    files[source] = 'scripts/vowen/cli/prim/lib/' + relative
  }
}
files['utilities/safe-delete.mjs'] =
  'scripts/vowen/cli/prim/utilities/safe-delete.mjs'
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
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n')
console.log(
  'Indexed primordial CLI with ' + Object.keys(files).length + ' local files',
)
