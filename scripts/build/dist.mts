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
import { builtinModules, createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const scriptPath = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(scriptPath), '../..')
const outputDirectory = process.env.VOWEN_DIST_DIR
  ? path.resolve(process.env.VOWEN_DIST_DIR)
  : path.join(root, 'dist')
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
  experimental: {
    cache: {
      assumeUnchanged: ['**/node_modules/**'],
      buildDependencies: [scriptPath, path.join(root, 'pnpm-lock.yaml')],
      dir: path.join(root, 'node_modules/.cache/rolldown/dist'),
    },
    importAttributes: true,
  },
  input: {
    'bin/vowen': path.join(root, 'bin/vowen.mts'),
    'bin/vowen-setup': path.join(root, 'src/vowen/wizard/entry.mts'),
    'bin/vowen-mcp': path.join(root, 'bin/vowen-mcp.mts'),
    'bin/vowen-daemon': path.join(root, 'bin/vowen-daemon.mts'),
    'scripts/setup/jouet': path.join(root, 'scripts/setup/jouet.mts'),
    'scripts/setup/vendor/packslip-verify': path.join(
      root,
      'scripts/setup/vendor/packslip-verify.mts',
    ),
    // This is loaded by the npm approval workflow from the installed
    // distribution. Keep it in the graph so its SDK and local helpers ship
    // inline instead of relying on the repository's node_modules.
    'scripts/registry/npm/scan/run': path.join(
      root,
      '.vowen/scripts/registry/npm/scan/run.mts',
    ),
  },
  platform: 'node',
  external: id =>
    id.startsWith('@opentui/') ||
    id === 'solid-js' ||
    id.startsWith('solid-js/'),
})
const { output: outputs } = await bundle.generate({
  dir: outputDirectory,
  format: 'esm',
  entryFileNames: '[name].mts',
  chunkFileNames: 'chunks/[name]-[hash].mts',
  sourcemap: false,
  minify: false,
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
  'bin/vowen.mts',
  'bin/vowen-mcp.mts',
  'bin/vowen-daemon.mts',
]) {
  chmodSync(path.join(outputDirectory, entry), 0o755)
}

const externalImports = new Set()
const outputFiles = new Set(outputs.map(chunk => chunk.fileName))
const nodeBuiltins = new Set(
  builtinModules.flatMap(specifier => [specifier, `node:${specifier}`]),
)
for (const chunk of outputs) {
  if (chunk.type !== 'chunk') {
    continue
  }
  for (const specifier of [...chunk.imports, ...chunk.dynamicImports]) {
    const localFile = path.posix.normalize(
      path.posix.join(path.posix.dirname(chunk.fileName), specifier),
    )
    if (
      !nodeBuiltins.has(specifier) &&
      !specifier.startsWith('@opentui/') &&
      specifier !== 'solid-js' &&
      !specifier.startsWith('solid-js/') &&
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

const catalogSource = path.join(root, 'src/vowen/catalog')
JSON.parse(readFileSync(path.join(catalogSource, 'manifest.json'), 'utf8'))
cpSync(catalogSource, path.join(outputDirectory, 'src/vowen/catalog'), {
  recursive: true,
})
for (const pkg of [
  'packages/prim',
  'packages/ai',
  'packages/pasta',
  'packages/check',
  'packages/lint',
  'packages/fmt',
  'packages/ship',
]) {
  cpSync(path.join(root, pkg), path.join(outputDirectory, pkg), {
    recursive: true,
    filter: src => !lstatSync(src).isSymbolicLink(),
  })
}
cpSync(path.join(root, 'bundles'), path.join(outputDirectory, 'bundles'), {
  recursive: true,
})
copyFileSync(
  path.join(root, 'src/vowen/config.schema.json'),
  path.join(outputDirectory, 'config.schema.json'),
)

const packageDirectory = findPackageDirectory('@optique/core')
const mcpServerPackageDirectory = findPackageDirectory(
  '@modelcontextprotocol/server',
)
const mcpClientPackageDirectory = findPackageDirectory(
  '@modelcontextprotocol/client',
)
copyFileSync(path.join(root, 'LICENSE'), path.join(outputDirectory, 'LICENSE'))
copyFileSync(
  path.join(packageDirectory, 'LICENSE'),
  path.join(outputDirectory, 'optique.LICENSE'),
)
copyFileSync(
  path.join(mcpServerPackageDirectory, 'LICENSE'),
  path.join(outputDirectory, 'modelcontextprotocol.LICENSE'),
)
const packageVersion = directory =>
  JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')).version
writeFileSync(
  path.join(outputDirectory, 'distribution.json'),
  JSON.stringify(
    {
      schemaVersion: 1,
      dependencies: {
        '@optique/core': JSON.parse(
          readFileSync(path.join(packageDirectory, 'package.json'), 'utf8'),
        ).version,
        '@modelcontextprotocol/client': packageVersion(
          mcpClientPackageDirectory,
        ),
        '@modelcontextprotocol/server': packageVersion(
          mcpServerPackageDirectory,
        ),
      },
    },
    null,
    2,
  ) + '\n',
)

console.log(
  `Built Vowen distribution in ${path.relative(root, outputDirectory)}`,
)
