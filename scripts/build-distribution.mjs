import {
  copyFileSync,
  cpSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outputDirectory = path.join(root, 'dist')
const require = createRequire(import.meta.url)

function findPackageDirectory(name) {
  let directory = path.dirname(require.resolve(name))
  while (true) {
    const packageFile = path.join(directory, 'package.json')
    try {
      if (JSON.parse(readFileSync(packageFile, 'utf8')).name === name) {
        return directory
      }
    } catch {}
    const parent = path.dirname(directory)
    if (parent === directory) {
      throw new Error(`Cannot locate package metadata for ${name}`)
    }
    directory = parent
  }
}

if (lstatSync(outputDirectory, { throwIfNoEntry: false })?.isSymbolicLink()) {
  throw new Error('Refusing to replace a symlink at dist/')
}
rmSync(outputDirectory, { recursive: true, force: true })
mkdirSync(outputDirectory, { recursive: true })

const bundle = await rolldown({
  input: {
    'bin/vowen': path.join(root, 'bin/vowen.mjs'),
    'bin/vowen-mcp': path.join(root, 'bin/vowen-mcp.mjs'),
    'bin/vowen-daemon': path.join(root, 'bin/vowen-daemon.mjs'),
    'scripts/setup/jouet': path.join(root, 'scripts/setup/jouet.mjs'),
    'scripts/setup/vendor/packslip-verify': path.join(
      root,
      'scripts/setup/vendor/packslip-verify.mjs',
    ),
  },
  platform: 'node',
})
const { output: outputs } = await bundle.generate({
  dir: outputDirectory,
  format: 'esm',
  entryFileNames: '[name].mjs',
  chunkFileNames: 'chunks/[name]-[hash].mjs',
  sourcemap: false,
})
for (const chunk of outputs) {
  if (chunk.type !== 'chunk') {
    throw new Error(`Unexpected distribution asset: ${chunk.fileName}`)
  }
  const file = path.join(outputDirectory, chunk.fileName)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, chunk.code)
}
await bundle.close()
for (const entry of [
  'bin/vowen.mjs',
  'bin/vowen-mcp.mjs',
  'bin/vowen-daemon.mjs',
]) {
  chmodSync(path.join(outputDirectory, entry), 0o755)
}

const externalImports = new Set()
const outputFiles = new Set(outputs.map(chunk => chunk.fileName))
for (const chunk of outputs) {
  if (chunk.type !== 'chunk') continue
  for (const specifier of [...chunk.imports, ...chunk.dynamicImports]) {
    const localFile = path.posix.normalize(
      path.posix.join(path.posix.dirname(chunk.fileName), specifier),
    )
    if (
      !specifier.startsWith('node:') &&
      !outputFiles.has(specifier) &&
      !outputFiles.has(localFile)
    ) {
      externalImports.add(specifier)
    }
  }
}
if (externalImports.size) {
  throw new Error(
    `Distribution contains external imports: ${[...externalImports].join(', ')}`,
  )
}

const catalogSource = path.join(root, 'catalog')
JSON.parse(readFileSync(path.join(catalogSource, 'manifest.json'), 'utf8'))
cpSync(catalogSource, path.join(outputDirectory, 'catalog'), {
  recursive: true,
})
cpSync(path.join(root, 'bundles'), path.join(outputDirectory, 'bundles'), {
  recursive: true,
})
mkdirSync(path.join(outputDirectory, 'template'), { recursive: true })
copyFileSync(
  path.join(root, 'template/inventory.json'),
  path.join(outputDirectory, 'template/inventory.json'),
)
copyFileSync(
  path.join(root, 'src/vowen/config.schema.json'),
  path.join(outputDirectory, 'config.schema.json'),
)

const packageDirectory = findPackageDirectory('@optique/core')
copyFileSync(
  path.join(packageDirectory, 'LICENSE'),
  path.join(outputDirectory, 'optique.LICENSE'),
)
writeFileSync(
  path.join(outputDirectory, 'distribution.json'),
  JSON.stringify(
    {
      schemaVersion: 1,
      dependencies: {
        '@optique/core': JSON.parse(
          readFileSync(path.join(packageDirectory, 'package.json'), 'utf8'),
        ).version,
      },
    },
    null,
    2,
  ) + '\n',
)

console.log(
  `Built standalone Vowen distribution in ${path.relative(root, outputDirectory)}`,
)
