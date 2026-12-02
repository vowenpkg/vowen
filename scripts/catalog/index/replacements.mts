import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../catalog',
)
const packagesRoot = path.join(root, 'packages')
const manifest = JSON.parse(
  readFileSync(path.join(packagesRoot, 'manifest.json'), 'utf8'),
)
const names = new Map(
  manifest.npm.map(([, entry]) => [entry.name, entry.package]),
)
const catalogPath = path.join(root, 'manifest.json')
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
catalog.entries = catalog.entries.filter(
  entry =>
    !entry.id.startsWith('module/') &&
    !entry.id.startsWith('package/') &&
    entry.id !== 'build/rolldown',
)
function files(directory, relative = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = relative + entry.name
    if (entry.isSymbolicLink()) throw new Error(`Symlink in registry: ${name}`)
    return entry.isDirectory()
      ? files(path.join(directory, entry.name), name + '/')
      : [name]
  })
}
for (const [, entry] of manifest.npm) {
  if (entry.available === false) continue
  const directory = path.join(packagesRoot, entry.directory)
  const folder = entry.directory
  if (!existsSync(path.join(directory, 'package.json'))) continue
  const pkg = JSON.parse(
    readFileSync(path.join(directory, 'package.json'), 'utf8'),
  )
  const dependencies = Object.keys(pkg.dependencies || {})
    .filter(name => names.has(name))
    .map(name => 'package/' + names.get(name))
  catalog.entries.push({
    id: 'package/' + entry.package,
    description: `Local package replacement for ${entry.package}`,
    dependencies: ['build/rolldown', ...dependencies],
    files: Object.fromEntries(
      files(directory).map(name => [
        `packages/${folder}/${name}`,
        `.vowen/scripts/packages/${folder}/${name}`,
      ]),
    ),
  })
}
catalog.entries = catalog.entries.filter(entry => entry.id !== 'build/rolldown')
catalog.entries.push({
  id: 'build/rolldown',
  description: 'Local package replacement bundling and unreachable assertions',
  files: {
    'build/rolldown.mjs': '.vowen/scripts/build/rolldown.mjs',
    'packages/manifest.json': '.vowen/scripts/packages/manifest.json',
  },
})
writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n')
