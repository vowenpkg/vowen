import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

const scriptPath = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(scriptPath), '../..')
const source = path.join(root, 'packages/prim')
const output = process.env.VOWEN_PRIM_BUILD_DIR
  ? path.resolve(process.env.VOWEN_PRIM_BUILD_DIR)
  : path.join(source, 'build')
const force = process.argv.includes('--force')
const require = createRequire(import.meta.url)

function latestMtime(target) {
  let stat
  try {
    stat = statSync(target)
  } catch {
    return 0
  }
  if (!stat.isDirectory()) {
    return stat.mtimeMs
  }
  let newest = 0
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name)
    const mtime = entry.isDirectory()
      ? latestMtime(full)
      : statSync(full).mtimeMs
    if (mtime > newest) {
      newest = mtime
    }
  }
  return newest
}

function isPrimBuildCurrent() {
  const expectedOutputs = [
    'bin/prim.mts',
    'src/index.mts',
    'acorn-wasm.cjs',
    'acorn.wasm.base64',
    'dependencies.json',
    'licenses/diff.LICENSE',
    'licenses/optique.LICENSE',
  ]
  let oldestOutput = Number.POSITIVE_INFINITY
  for (const rel of expectedOutputs) {
    const full = path.join(output, rel)
    if (!existsSync(full)) {
      return false
    }
    const mtime = statSync(full).mtimeMs
    if (mtime < oldestOutput) {
      oldestOutput = mtime
    }
  }
  const newestInput = Math.max(
    latestMtime(path.join(source, 'bin')),
    latestMtime(path.join(source, 'src')),
    latestMtime(path.join(source, 'lib')),
    latestMtime(scriptPath),
    latestMtime(path.join(root, 'pnpm-lock.yaml')),
  )
  return oldestOutput >= newestInput
}

export async function main(args = process.argv.slice(2)): Promise<number> {
  const forceBuild = args.includes('--force')
  if (!forceBuild && isPrimBuildCurrent()) {
    console.log(
      `Standalone Prim bundles and assets are current in ${path.relative(root, output)}`,
    )
    return 0
  }

  function packageRoot(name) {
    let directory = path.dirname(require.resolve(name))
    while (directory !== path.dirname(directory)) {
      const candidate = path.join(directory, 'package.json')
      try {
        const packageJson = JSON.parse(readFileSync(candidate, 'utf8'))
        if (packageJson.name === name) {
          return { directory, packageJson }
        }
      } catch {
        // Missing or invalid package.json — keep walking upward.
      }
      directory = path.dirname(directory)
    }
    throw new Error(`Cannot locate package metadata for ${name}`)
  }

  const { rolldown } = await import('rolldown')
  const { directCjsCalls } =
    await import('../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts')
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
    plugins: [directCjsCalls()],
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
  const wasmBytes = readFileSync(path.join(parserRoot, 'acorn.wasm'))

  const licenses = path.join(output, 'licenses')
  await mkdir(licenses, { recursive: true })
  const provenance = { schemaVersion: 1, dependencies: {} }
  const writeTasks = [
    writeFile(path.join(output, 'acorn-wasm.cjs'), embeddedParser),
    writeFile(
      path.join(output, 'acorn.wasm.base64'),
      wasmBytes.toString('base64'),
    ),
  ]
  for (const [name, packageName] of [
    ['diff', 'diff'],
    ['optique', '@optique/core'],
  ]) {
    const pkg = packageRoot(packageName)
    const licensePath = path.join(pkg.directory, 'LICENSE')
    const licenseBytes = readFileSync(licensePath)
    writeTasks.push(
      copyFile(licensePath, path.join(licenses, `${name}.LICENSE`)),
    )
    provenance.dependencies[name] = {
      name: packageName,
      version: pkg.packageJson.version,
      license: pkg.packageJson.license,
      licenseSha256: createHash('sha256').update(licenseBytes).digest('hex'),
    }
  }
  const parser = packageRoot('@ultrathink/acorn.rs.wasm')
  provenance.dependencies.parser = {
    name: parser.packageJson.name,
    version: parser.packageJson.version,
    license: parser.packageJson.license,
    wasmSha256: createHash('sha256').update(wasmBytes).digest('hex'),
  }
  writeTasks.push(
    writeFile(
      path.join(output, 'dependencies.json'),
      JSON.stringify(provenance, null, 2) + '\n',
    ),
  )
  await Promise.all(writeTasks)

  console.log(
    `Built standalone Prim bundles and assets in ${path.relative(root, output)}`,
  )
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Bundle the standalone Prim CLI/library and embedded Acorn WASM assets into packages/prim/build',
  help: 'Usage: node scripts/catalog/build-prim.mts [--force] [--json]',
  json: 'result',
  intents: ['build prim bundles', 'bundle standalone prim cli'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)), SCRIPT_META)
}
