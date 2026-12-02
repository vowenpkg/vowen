import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const scriptPath = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(scriptPath), '../..')
const source = path.join(root, 'packages/prim')
const output = process.env.VOWEN_PRIM_BUILD_DIR
  ? path.resolve(process.env.VOWEN_PRIM_BUILD_DIR)
  : path.join(source, 'build')
const require = createRequire(import.meta.url)
function packageRoot(name) {
  let directory = path.dirname(require.resolve(name))
  while (directory !== path.dirname(directory)) {
    const candidate = path.join(directory, 'package.json')
    try {
      if (JSON.parse(readFileSync(candidate, 'utf8')).name === name) {
        return {
          directory,
          packageJson: JSON.parse(readFileSync(candidate, 'utf8')),
        }
      }
    } catch {}
    directory = path.dirname(directory)
  }
  throw new Error(`Cannot locate package metadata for ${name}`)
}

rmSync(output, { recursive: true, force: true })
mkdirSync(output, { recursive: true })

const bundle = await rolldown({
  experimental: {
    cache: {
      assumeUnchanged: ['**/node_modules/**'],
      buildDependencies: [scriptPath, path.join(root, 'pnpm-lock.yaml')],
      dir: path.join(root, 'node_modules/.cache/rolldown/prim'),
    },
    importAttributes: true,
  },
  input: {
    'bin/prim': path.join(source, 'bin/prim.mts'),
    'src/index': path.join(source, 'src/index.mts'),
  },
  platform: 'node',
})
await bundle.write({
  dir: output,
  format: 'esm',
  entryFileNames: '[name].mts',
  chunkFileNames: 'chunks/[name]-[hash].mts',
  sourcemap: false,
})
await bundle.close()

const parserEntry = require.resolve('@ultrathink/acorn.rs.wasm')
const parserRoot = path.dirname(parserEntry)
const parserSource = readFileSync(parserEntry, 'utf8')
const embeddedParser = parserSource.replace(
  /const wasmPath = `\$\{__dirname\}\/\.\/acorn\.wasm`;\s*const wasmBytes = require\('fs'\)\.readFileSync\(wasmPath\);/,
  "const wasmPath = `${__dirname}/./acorn.wasm.base64`;\nconst wasmBytes = Buffer.from(require('fs').readFileSync(wasmPath, 'utf8'), 'base64');",
)
if (embeddedParser === parserSource) {
  throw new Error('Unexpected Acorn WASM package loader shape')
}
writeFileSync(path.join(output, 'acorn-wasm.cjs'), embeddedParser)
writeFileSync(
  path.join(output, 'acorn.wasm.base64'),
  readFileSync(path.join(parserRoot, 'acorn.wasm')).toString('base64'),
)

const licenses = path.join(output, 'licenses')
mkdirSync(licenses)
const provenance = { schemaVersion: 1, dependencies: {} }
for (const [name, packageName] of [
  ['diff', 'diff'],
  ['optique', '@optique/core'],
]) {
  const pkg = packageRoot(packageName)
  const licensePath = path.join(pkg.directory, 'LICENSE')
  copyFileSync(licensePath, path.join(licenses, `${name}.LICENSE`))
  const digest = createHash('sha256')
    .update(readFileSync(licensePath))
    .digest('hex')
  provenance.dependencies[name] = {
    name: packageName,
    version: pkg.packageJson.version,
    license: pkg.packageJson.license,
    licenseSha256: digest,
  }
}
const parser = packageRoot('@ultrathink/acorn.rs.wasm')
provenance.dependencies.parser = {
  name: parser.packageJson.name,
  version: parser.packageJson.version,
  license: parser.packageJson.license,
  wasmSha256: createHash('sha256')
    .update(readFileSync(path.join(parserRoot, 'acorn.wasm')))
    .digest('hex'),
}
writeFileSync(
  path.join(output, 'dependencies.json'),
  JSON.stringify(provenance, null, 2) + '\n',
)

console.log(
  `Built standalone Prim bundles and assets in ${path.relative(root, output)}`,
)
