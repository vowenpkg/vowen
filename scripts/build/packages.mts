#!/usr/bin/env node
/**
 * @file Compile all publishable `@vowen/*` workspace packages under `packages/*`
 *   to explicit CommonJS (`.cjs`) bundles + `.d.cts` TypeScript declarations
 *   inside each package's `dist/` directory.
 *   Running in topological order ensures workspace dependencies (for example,
 *   `@vowen/purl`, `@vowen/core-security-scanner`, `@vowen/guard`) emit their
 *   `.cjs` and `.d.cts` outputs before dependent packages compile against them.
 */

import { execFile as execFileCb } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { builtinModules } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { rolldown } from 'rolldown'

import { directCjsCalls } from '../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'
import { REPO_ROOT } from '../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'
import { getScriptLogger } from '../../.vowen/scripts/process/script-output.mts'

const execFileAsync = promisify(execFileCb)

const NODE_BUILTINS = new Set(
  builtinModules.flatMap(specifier => [specifier, `node:${specifier}`]),
)

interface ConditionalExport {
  readonly types?: string | undefined
  readonly source?: string | undefined
  readonly default?: string | undefined
}

interface WorkspacePackageManifest {
  readonly name: string
  readonly version: string
  readonly private?: boolean | undefined
  readonly bin?: Record<string, string> | string | undefined
  readonly exports?: Record<string, string | ConditionalExport> | undefined
  readonly dependencies?: Readonly<Record<string, string>> | undefined
  readonly optionalDependencies?: Readonly<Record<string, string>> | undefined
  readonly peerDependencies?: Readonly<Record<string, string>> | undefined
}

export interface PackageBuildPlan {
  readonly dirName: string
  readonly pkgDir: string
  readonly manifest: WorkspacePackageManifest
  readonly inputs: Readonly<Record<string, string>>
  readonly binOutputs: readonly string[]
  readonly exportSources: readonly string[]
  readonly expectedTypeOutputs: readonly string[]
  readonly externalDeps: ReadonlySet<string>
}

function stripLeadingDotSlash(value: string): string {
  return value.replace(/^\.\//u, '')
}

function deriveEntryNameFromDistPath(distTarget: string): string | undefined {
  const cleaned = stripLeadingDotSlash(distTarget)
  if (!cleaned.startsWith('dist/') || !cleaned.endsWith('.cjs')) {
    return undefined
  }
  return cleaned.slice('dist/'.length, -'.cjs'.length)
}

function collectExportEntries(
  pkgDir: string,
  manifest: WorkspacePackageManifest,
): {
  readonly inputs: Record<string, string>
  readonly exportSources: string[]
  readonly expectedTypeOutputs: string[]
} {
  const inputs: Record<string, string> = {}
  const exportSources: string[] = []
  const expectedTypeOutputs: string[] = []
  if (!manifest.exports || typeof manifest.exports !== 'object') {
    return { inputs, exportSources, expectedTypeOutputs }
  }
  for (const value of Object.values(manifest.exports)) {
    if (!value || typeof value !== 'object') {
      continue
    }
    const entryName =
      typeof value.default === 'string'
        ? deriveEntryNameFromDistPath(value.default)
        : undefined
    if (entryName && typeof value.source === 'string') {
      const srcAbs = path.resolve(pkgDir, value.source)
      inputs[entryName] = srcAbs
      if (!exportSources.includes(srcAbs)) {
        exportSources.push(srcAbs)
      }
    }
    if (typeof value.types === 'string') {
      const relType = stripLeadingDotSlash(value.types)
      if (relType.startsWith('dist/')) {
        expectedTypeOutputs.push(relType.slice('dist/'.length))
      }
    }
  }
  return { inputs, exportSources, expectedTypeOutputs }
}

function collectBinEntries(
  pkgDir: string,
  manifest: WorkspacePackageManifest,
  inputs: Record<string, string>,
): string[] {
  const binOutputs: string[] = []
  const binTargets: string[] =
    typeof manifest.bin === 'string'
      ? [manifest.bin]
      : manifest.bin && typeof manifest.bin === 'object'
        ? Object.values(manifest.bin)
        : []
  for (const binTarget of binTargets) {
    const entryName = deriveEntryNameFromDistPath(binTarget)
    if (!entryName) {
      continue
    }
    const srcAbs = path.resolve(pkgDir, `${entryName}.mts`)
    if (!existsSync(srcAbs)) {
      throw new Error(
        `Cannot locate TypeScript source "${entryName}.mts" for bin "${binTarget}" in ${manifest.name}.`,
      )
    }
    inputs[entryName] = srcAbs
    const outRel = `${entryName}.cjs`
    if (!binOutputs.includes(outRel)) {
      binOutputs.push(outRel)
    }
  }
  return binOutputs
}

function collectExternalDeps(manifest: WorkspacePackageManifest): Set<string> {
  const externalDeps = new Set<string>()
  for (const section of [
    manifest.dependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ]) {
    if (!section) {
      continue
    }
    for (const depName of Object.keys(section)) {
      externalDeps.add(depName)
    }
  }
  return externalDeps
}

function sortPlansTopologically(
  byName: ReadonlyMap<string, PackageBuildPlan>,
): PackageBuildPlan[] {
  const ordered: PackageBuildPlan[] = []
  const placed = new Set<string>()
  const names = [...byName.keys()].toSorted()
  while (placed.size < names.length) {
    const ready = names.filter(name => {
      if (placed.has(name)) {
        return false
      }
      const plan = byName.get(name)!
      return [...plan.externalDeps].every(
        dep => dep === name || !byName.has(dep) || placed.has(dep),
      )
    })
    if (ready.length === 0) {
      const remaining = names.filter(name => !placed.has(name))
      throw new Error(
        `Cyclic workspace dependency detected among: ${remaining.join(', ')}`,
      )
    }
    for (const name of ready) {
      placed.add(name)
      ordered.push(byName.get(name)!)
    }
  }
  return ordered
}

export function discoverWorkspacePackagePlans(
  repoRoot: string = REPO_ROOT,
): PackageBuildPlan[] {
  const packagesDir = path.join(repoRoot, 'packages')
  const byName = new Map<string, PackageBuildPlan>()

  for (const dirName of readdirSync(packagesDir).toSorted()) {
    const pkgDir = path.join(packagesDir, dirName)
    const manifestPath = path.join(pkgDir, 'package.json')
    if (!existsSync(manifestPath)) {
      continue
    }
    const manifest = JSON.parse(
      readFileSync(manifestPath, 'utf8'),
    ) as WorkspacePackageManifest
    if (manifest.private === true) {
      continue
    }
    const { inputs, exportSources, expectedTypeOutputs } = collectExportEntries(
      pkgDir,
      manifest,
    )
    const binOutputs = collectBinEntries(pkgDir, manifest, inputs)
    byName.set(manifest.name, {
      dirName,
      pkgDir,
      manifest,
      inputs,
      binOutputs,
      exportSources,
      expectedTypeOutputs: [...new Set(expectedTypeOutputs)].toSorted(),
      externalDeps: collectExternalDeps(manifest),
    })
  }
  return sortPlansTopologically(byName)
}

function isDeclaredExternal(
  id: string,
  externalDeps: ReadonlySet<string>,
): boolean {
  if (NODE_BUILTINS.has(id)) {
    return true
  }
  for (const dep of externalDeps) {
    if (id === dep || id.startsWith(`${dep}/`)) {
      return true
    }
  }
  return false
}

function rewriteDeclarationSpecifiersToCjs(
  dtsText: string,
  targetRel: string,
  hasExternalSiblings: boolean,
): string {
  return dtsText.replace(
    /((?:from|import\s*\()\s*['"])(\.[^'"]+)\.(?:mts|mjs|ts|js)(['"])/gu,
    (_full, prefix: string, rawSpec: string, suffix: string) => {
      let spec = rawSpec
      if (hasExternalSiblings) {
        const fromDir = path.posix.dirname(targetRel)
        const resolved = path.posix.normalize(path.posix.join(fromDir, spec))
        if (resolved.startsWith('../')) {
          const stripped = resolved.replace(/^(?:\.\.\/)+/u, '')
          const externalTarget = `_external/${stripped}`
          let rel = path.posix.relative(fromDir, externalTarget)
          if (!rel.startsWith('.')) {
            rel = `./${rel}`
          }
          spec = rel
        }
      }
      return `${prefix}${spec}.cjs${suffix}`
    },
  )
}

async function collectFilesRecursive(
  baseDir: string,
  relPrefix = '',
): Promise<string[]> {
  const entries = await readdir(baseDir, { withFileTypes: true }).catch(
    () => [],
  )
  const files: string[] = []
  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    const full = path.join(baseDir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectFilesRecursive(full, rel)))
    } else if (entry.isFile()) {
      files.push(rel)
    }
  }
  return files
}

function resolveEmittedDtsRoot(
  outDir: string,
  emitted: readonly string[],
  plan: PackageBuildPlan,
): { readonly sourceRoot: string; readonly relPrefix: string } {
  const nestedPkgRoot = path.join(outDir, plan.dirName)
  if (existsSync(nestedPkgRoot) && statSync(nestedPkgRoot).isDirectory()) {
    return { sourceRoot: nestedPkgRoot, relPrefix: '' }
  }
  if (plan.expectedTypeOutputs.length === 0) {
    return { sourceRoot: outDir, relPrefix: '' }
  }
  const firstExpected = plan.expectedTypeOutputs[0]!
  if (emitted.includes(firstExpected.replace(/\.d\.cts$/u, '.d.mts'))) {
    return { sourceRoot: outDir, relPrefix: '' }
  }
  const slashIdx = firstExpected.indexOf('/')
  if (slashIdx > 0) {
    const candidatePrefix = firstExpected.slice(0, slashIdx)
    const strippedName = firstExpected
      .slice(slashIdx + 1)
      .replace(/\.d\.cts$/u, '.d.mts')
    if (emitted.includes(strippedName)) {
      return { sourceRoot: outDir, relPrefix: `${candidatePrefix}/` }
    }
  }
  return { sourceRoot: outDir, relPrefix: '' }
}

async function copyDeclarationFile(
  srcPath: string,
  destPath: string,
  targetRel: string,
  hasExternalSiblings: boolean,
): Promise<void> {
  const raw = (await readFile(srcPath, 'utf8'))
    .replace(/\r\n/gu, '\n')
    .replace(/^#![^\n]*\n/u, '')
  const rewritten = rewriteDeclarationSpecifiersToCjs(
    raw,
    targetRel,
    hasExternalSiblings,
  )
  await mkdir(path.dirname(destPath), { recursive: true })
  const existing = await readFile(destPath, 'utf8').catch(() => undefined)
  if (existing !== rewritten) {
    await writeFile(destPath, rewritten, 'utf8')
  }
}

async function runTsrsDeclarationEmit(
  tsrsBin: string,
  outDir: string,
  exportSources: readonly string[],
  repoRoot: string,
): Promise<string> {
  try {
    await execFileAsync(
      tsrsBin,
      [
        '--declaration',
        '--emitDeclarationOnly',
        '--noEmit',
        'false',
        '--noEmitOnError',
        'false',
        '--skipLibCheck',
        '--target',
        'ES2024',
        '--module',
        'ESNext',
        '--moduleResolution',
        'bundler',
        '--allowImportingTsExtensions',
        '--resolveJsonModule',
        '--outDir',
        outDir,
        ...exportSources,
      ],
      {
        cwd: repoRoot,
        maxBuffer: 32 * 1024 * 1024,
        shell: process.platform === 'win32',
      },
    )
    return ''
  } catch (error) {
    const err = error as {
      stderr?: string
      stdout?: string
      message?: string
    }
    return (err.stderr || err.stdout || err.message || '').slice(0, 600)
  }
}

async function copySiblingDeclarations(
  outDir: string,
  distDir: string,
  emitted: readonly string[],
  dirName: string,
  written: Set<string>,
): Promise<void> {
  for (const relFile of emitted) {
    if (
      relFile.startsWith(`${dirName}/`) ||
      (!relFile.endsWith('.d.mts') && !relFile.endsWith('.d.ts'))
    ) {
      continue
    }
    const targetRel = `_external/${relFile.replace(/\.d\.mts$/u, '.d.cts')}`
    await copyDeclarationFile(
      path.join(outDir, relFile),
      path.join(distDir, targetRel),
      targetRel,
      false,
    )
    written.add(targetRel)
  }
}

async function emitPackageDeclarations(
  plan: PackageBuildPlan,
  distDir: string,
  repoRoot: string,
): Promise<Set<string>> {
  const written = new Set<string>()
  if (plan.exportSources.length === 0) {
    return written
  }
  const tsrsBin = path.join(
    repoRoot,
    'node_modules/.bin',
    process.platform === 'win32' ? 'tsrs.cmd' : 'tsrs',
  )
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'vowen-dts-'))
  try {
    const outDir = path.join(tempDir, 'out')
    const tsrsDiagnostics = await runTsrsDeclarationEmit(
      tsrsBin,
      outDir,
      plan.exportSources,
      repoRoot,
    )
    const emitted = await collectFilesRecursive(outDir)
    const { sourceRoot, relPrefix } = resolveEmittedDtsRoot(
      outDir,
      emitted,
      plan,
    )
    const hasExternalSiblings = sourceRoot !== outDir
    for (const relFile of await collectFilesRecursive(sourceRoot)) {
      if (!relFile.endsWith('.d.mts') && !relFile.endsWith('.d.ts')) {
        continue
      }
      const targetRel = `${relPrefix}${relFile.replace(/\.d\.mts$/u, '.d.cts')}`
      await copyDeclarationFile(
        path.join(sourceRoot, relFile),
        path.join(distDir, targetRel),
        targetRel,
        hasExternalSiblings,
      )
      written.add(targetRel)
    }
    if (hasExternalSiblings) {
      await copySiblingDeclarations(
        outDir,
        distDir,
        emitted,
        plan.dirName,
        written,
      )
    }
    for (const expectedRel of plan.expectedTypeOutputs) {
      const full = path.join(distDir, expectedRel)
      if (!existsSync(full) || statSync(full).size === 0) {
        throw new Error(
          `Type declaration "${expectedRel}" was not emitted for ${plan.manifest.name} (emitted: ${emitted.join(', ') || 'none'}; diagnostics: ${tsrsDiagnostics}).`,
        )
      }
    }
    return written
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

async function copyPrimRuntimeAssets(
  plan: PackageBuildPlan,
  distDir: string,
  written: Set<string>,
): Promise<void> {
  if (plan.manifest.name !== '@vowen/prim') {
    return
  }
  const buildDir = path.join(plan.pkgDir, 'build')
  for (const assetName of ['acorn-wasm.cjs', 'acorn.wasm.base64']) {
    const src = path.join(buildDir, assetName)
    if (!existsSync(src)) {
      throw new Error(
        `Missing @vowen/prim runtime asset "${src}". Run \`pnpm run build:prim\` first.`,
      )
    }
    const dest = path.join(distDir, assetName)
    await copyFile(src, dest)
    written.add(assetName)
  }
}

async function pruneStaleFiles(
  baseDir: string,
  keepRelPaths: ReadonlySet<string>,
  relPrefix = '',
): Promise<void> {
  const entries = await readdir(baseDir, { withFileTypes: true }).catch(
    () => [],
  )
  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    const full = path.join(baseDir, entry.name)
    if (entry.isDirectory()) {
      let hasKept = false
      const dirPrefix = `${rel}/`
      for (const kept of keepRelPaths) {
        if (kept.startsWith(dirPrefix)) {
          hasKept = true
          break
        }
      }
      if (!hasKept) {
        await rm(full, { recursive: true, force: true })
      } else {
        await pruneStaleFiles(full, keepRelPaths, rel)
      }
    } else if (!keepRelPaths.has(rel)) {
      await rm(full, { force: true })
    }
  }
}

async function writeCompiledChunks(
  outputs: ReadonlyArray<{
    readonly type: string
    readonly fileName: string
    readonly code?: string
  }>,
  plan: PackageBuildPlan,
  distDir: string,
): Promise<Set<string>> {
  const binSet = new Set(plan.binOutputs)
  const written = new Set<string>()
  for (const chunk of outputs) {
    if (chunk.type !== 'chunk' || typeof chunk.code !== 'string') {
      throw new Error(
        `Unexpected non-chunk output "${chunk.fileName}" for ${plan.manifest.name}.`,
      )
    }
    if (/(?:^|[^\w$])(?:var|const|let|function)\s+__name\b/u.test(chunk.code)) {
      throw new Error(
        `Built chunk "${chunk.fileName}" for ${plan.manifest.name} contains __name() helper (V8 dictionary-mode deopt).`,
      )
    }
    let code = chunk.code.replace(/\r\n/gu, '\n')
    if (
      binSet.has(chunk.fileName) &&
      !code.startsWith('#!/usr/bin/env node\n')
    ) {
      code = `#!/usr/bin/env node\n${code}`
    }
    const dest = path.join(distDir, chunk.fileName)
    await mkdir(path.dirname(dest), { recursive: true })
    const existing = await readFile(dest, 'utf8').catch(() => undefined)
    if (existing !== code) {
      await writeFile(dest, code, 'utf8')
    }
    if (binSet.has(chunk.fileName)) {
      await chmod(dest, 0o755)
    }
    written.add(chunk.fileName)
  }
  return written
}

function assertNoUnexpectedExternals(
  outputs: ReadonlyArray<{
    readonly type: string
    readonly fileName: string
    readonly imports?: readonly string[]
    readonly dynamicImports?: readonly string[]
  }>,
  plan: PackageBuildPlan,
  written: ReadonlySet<string>,
): void {
  const unexpectedExternals = new Set<string>()
  for (const chunk of outputs) {
    if (chunk.type !== 'chunk') {
      continue
    }
    for (const specifier of [
      ...(chunk.imports ?? []),
      ...(chunk.dynamicImports ?? []),
    ]) {
      const localFile = path.posix.normalize(
        path.posix.join(path.posix.dirname(chunk.fileName), specifier),
      )
      if (
        !isDeclaredExternal(specifier, plan.externalDeps) &&
        !written.has(specifier) &&
        !written.has(localFile)
      ) {
        unexpectedExternals.add(specifier)
      }
    }
  }
  if (unexpectedExternals.size > 0) {
    throw new Error(
      `Built ${plan.manifest.name} contains undeclared external imports: ${[...unexpectedExternals].join(', ')}`,
    )
  }
}

export async function buildWorkspacePackage(
  plan: PackageBuildPlan,
  repoRoot: string = REPO_ROOT,
): Promise<{ name: string; files: number }> {
  const inputKeys = Object.keys(plan.inputs)
  if (inputKeys.length === 0) {
    return { name: plan.manifest.name, files: 0 }
  }
  const distDir = path.join(plan.pkgDir, 'dist')
  await mkdir(distDir, { recursive: true })

  const bundle = await rolldown({
    input: { ...plan.inputs },
    platform: 'node',
    plugins: [directCjsCalls()],
    external: id => isDeclaredExternal(id, plan.externalDeps),
  })
  let outputs
  try {
    ;({ output: outputs } = await bundle.generate({
      charset: 'ascii',
      comments: {
        annotation: true,
        jsdoc: false,
        legal: true,
      },
      dir: distDir,
      format: 'cjs',
      exports: 'named',
      entryFileNames: '[name].cjs',
      chunkFileNames: 'chunks/[name]-[hash].cjs',
      sourcemap: false,
      minify: false,
    }))
  } finally {
    await bundle.close()
  }

  const written = await writeCompiledChunks(outputs, plan, distDir)
  assertNoUnexpectedExternals(outputs, plan, written)
  await copyPrimRuntimeAssets(plan, distDir, written)
  const dtsFiles = await emitPackageDeclarations(plan, distDir, repoRoot)
  for (const file of dtsFiles) {
    written.add(file)
  }
  await pruneStaleFiles(distDir, written)

  return { name: plan.manifest.name, files: written.size }
}

export async function buildAllWorkspacePackages(
  repoRoot: string = REPO_ROOT,
): Promise<Array<{ name: string; files: number }>> {
  const plans = discoverWorkspacePackagePlans(repoRoot)
  const results: Array<{ name: string; files: number }> = []
  for (const plan of plans) {
    results.push(await buildWorkspacePackage(plan, repoRoot))
  }
  return results
}

export async function main(): Promise<number> {
  const logger = getScriptLogger()
  const results = await buildAllWorkspacePackages(REPO_ROOT)
  const builtCount = results.filter(item => item.files > 0).length
  const totalFiles = results.reduce((sum, item) => sum + item.files, 0)
  logger.info(
    `[build:packages] compiled ${builtCount} workspace package(s) (${totalFiles} dist files) to explicit .cjs + .d.cts`,
  )
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Compile all publishable @vowen/* workspace packages and bins to explicit .cjs bundles and .d.cts declarations',
  help: 'Usage: node scripts/build/packages.mts',
  json: 'result',
  intents: ['build workspace packages', 'compile packages'],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
