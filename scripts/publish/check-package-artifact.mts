#!/usr/bin/env node
// max-file-lines: verification-gate: cohesive tarball packer and isolated ESM/CJS/bin smoke verifier.
/**
 * @file Pack-then-verify artifact smoke gate for all publishable Vowen
 *   packages (`@vowen/*` workspace packages + root `@vowen/cli`, plus optional
 *   staged native leaf packages).
 *   Packs every package with `pnpm pack --config.ignore-scripts=true`, verifies
 *   tarball payload structure (explicit `.cjs` entrypoints/bins, `.d.cts` type
 *   declarations, `publishConfig.provenance: true`, `./package.json` export, no
 *   remaining `workspace:*` specs, LF bin shebangs), unpacks all tarballs into
 *   an isolated temp `node_modules/`, and verifies both ESM `import()` and CJS
 *   `require()` plus CLI bin execution from inside `node_modules/`.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { tarExecutable } from '../../.vowen/scripts/archives/tar-executable.mts'
import { writeThroughMirrorLock } from '../../.vowen/scripts/fs/mirror-lock.mts'
import {
  parseGitHubSlug,
  RAW_HEAD_REF,
  rawBaseUrl,
} from '../../.vowen/scripts/github/raw-url.mts'
import {
  findBogusPackEntries,
  findGlobFilesEntries,
  findMissingEssentialRootFiles,
  hasRequiredFilesField,
  isAlwaysIncludedRootFile,
} from '../../.vowen/scripts/pack/packlist-rules.mts'
import { REPO_ROOT } from '../../.vowen/scripts/paths.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'
import {
  getScriptArgs,
  getScriptLogger,
} from '../../.vowen/scripts/process/script-output.mts'
import { assertUnpackedSecurityPatches } from './check-security-patches-artifact.mts'
import { buildPublishPlan } from './native-packages.mts'

const requireFromHere = createRequire(import.meta.url)

type PinReadmeAssetsFn = (readme: string, slug: string, ref: string) => string
type FindRawHeadRefsFn = (readme: string, slug: string) => string[]

let cachedPinReadmeAssets: PinReadmeAssetsFn | undefined
let cachedFindRawHeadRefs: FindRawHeadRefsFn | undefined

function readmeNeedsAssetPinCheck(readme: string, slug: string): boolean {
  return (
    readme.includes('assets/') ||
    readme.includes(rawBaseUrl(slug, RAW_HEAD_REF))
  )
}

function loadPinReadmeAssets(): PinReadmeAssetsFn {
  if (!cachedPinReadmeAssets) {
    const mod = requireFromHere(
      '../../.vowen/scripts/registry/pin-readme.mts',
    ) as { readonly pinReadmeAssets: PinReadmeAssetsFn }
    cachedPinReadmeAssets = mod.pinReadmeAssets
  }
  return cachedPinReadmeAssets
}

function loadFindRawHeadRefs(): FindRawHeadRefsFn {
  if (!cachedFindRawHeadRefs) {
    const mod = requireFromHere(
      '../../.vowen/scripts/check/packed-readme-pins-release-refs.mts',
    ) as { readonly findRawHeadRefs: FindRawHeadRefsFn }
    cachedFindRawHeadRefs = mod.findRawHeadRefs
  }
  return cachedFindRawHeadRefs
}

export interface PackedManifest {
  readonly name: string
  readonly version: string
  readonly main?: string | undefined
  readonly browser?: unknown
  readonly types?: string | undefined
  readonly files?: readonly string[] | undefined
  readonly bin?: string | Readonly<Record<string, string>> | undefined
  readonly exports?: unknown
  readonly os?: readonly string[] | undefined
  readonly cpu?: readonly string[] | undefined
  readonly scripts?: Readonly<Record<string, string>> | undefined
  readonly publishConfig?:
    | {
        readonly access?: string | undefined
        readonly provenance?: boolean | undefined
      }
    | undefined
  readonly dependencies?: Readonly<Record<string, string>> | undefined
  readonly optionalDependencies?: Readonly<Record<string, string>> | undefined
  readonly peerDependencies?: Readonly<Record<string, string>> | undefined
}

const PACKSLIP_VERIFY_SHA256 =
  '1579081be3ba141addbdafe311d33a12897394af75fdc36dc830b957ac693324'
const DTS_SPECIFIER_RE = /(?:from|import\s*\()\s*['"](\.[^'"]+)['"]/gu

export interface PackedTarballRecord {
  readonly name: string
  readonly version: string
  readonly pkgDir: string
  readonly tarballPath: string
  readonly manifest: PackedManifest
  readonly entries: readonly string[]
}

function runCommandChecked(
  command: string,
  args: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv | undefined },
): string {
  const result = spawnSync(command, [...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
    shell: process.platform === 'win32' && command === 'pnpm',
  })
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed (status ${result.status}) in ${options.cwd}:\n${result.stderr || result.stdout}`,
    )
  }
  return result.stdout ?? ''
}

function normalizeTarEntry(entry: string): string {
  return entry.replace(/\\/gu, '/').replace(/^\.\//u, '').trim()
}

function tarballFileName(name: string, version: string): string {
  return `${name.replace(/^@/u, '').replace('/', '-')}-${version}.tgz`
}

function collectShippedExportTargets(
  exportsField: unknown,
  out: Array<{ subpath: string; condition: string; target: string }>,
  subpath = '.',
  condition = 'default',
): void {
  if (typeof exportsField === 'string') {
    if (exportsField.startsWith('./') && !exportsField.includes('*')) {
      out.push({ subpath, condition, target: exportsField.slice(2) })
    }
    return
  }
  if (
    !exportsField ||
    typeof exportsField !== 'object' ||
    Array.isArray(exportsField)
  ) {
    return
  }
  const entries = Object.entries(exportsField as Record<string, unknown>)
  const isSubpathMap = entries.some(([key]) => key.startsWith('.'))
  for (const [key, value] of entries) {
    if (isSubpathMap) {
      collectShippedExportTargets(value, out, key, 'default')
    } else if (key !== 'source') {
      collectShippedExportTargets(value, out, subpath, key)
    }
  }
}

function maybePinReadmeForPack(
  pkgDir: string,
  slug: string | undefined,
  releaseTag: string,
): {
  readonly readmePath: string
  readonly hadAssetRef: boolean
  readonly originalReadme?: string | undefined
} {
  const readmePath = path.join(pkgDir, 'README.md')
  if (!slug || !existsSync(readmePath)) {
    return { readmePath, hadAssetRef: false }
  }
  const originalReadme = readFileSync(readmePath, 'utf8')
  const hadAssetRef = readmeNeedsAssetPinCheck(originalReadme, slug)
  if (!hadAssetRef) {
    return { readmePath, hadAssetRef: false }
  }
  const pinnedReadme = loadPinReadmeAssets()(originalReadme, slug, releaseTag)
  if (pinnedReadme === originalReadme) {
    return { readmePath, hadAssetRef }
  }
  writeThroughMirrorLock(readmePath, pinnedReadme)
  return { readmePath, hadAssetRef, originalReadme }
}

function assertPackedReadmePinned(
  tarballPath: string,
  record: PackedTarballRecord,
  slug: string | undefined,
  pkgDir: string,
  env: NodeJS.ProcessEnv,
  options: { readonly releaseTag: string; readonly hadAssetRef: boolean },
): void {
  if (!slug || !record.entries.includes('package/README.md')) {
    return
  }
  const packedReadme = runCommandChecked(
    tarExecutable(),
    ['-xOzf', tarballPath, 'package/README.md'],
    { cwd: pkgDir, env },
  )
  if (readmeNeedsAssetPinCheck(packedReadme, slug)) {
    const surviving = loadFindRawHeadRefs()(packedReadme, slug)
    if (surviving.length > 0) {
      throw new Error(
        `Packed ${record.name}@${record.version} README retains unpinned HEAD ref(s): ${surviving.join(', ')}`,
      )
    }
  }
  if (
    options.hadAssetRef &&
    !packedReadme.includes(rawBaseUrl(slug, options.releaseTag))
  ) {
    throw new Error(
      `Packed ${record.name}@${record.version} README does not pin asset refs to ${options.releaseTag}.`,
    )
  }
}

export function packPackageTarball(
  pkgDir: string,
  destinationDir: string,
  env: NodeJS.ProcessEnv = process.env,
): PackedTarballRecord {
  const diskManifest = JSON.parse(
    readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
  ) as PackedManifest & {
    readonly repository?:
      | string
      | { readonly url?: string | undefined }
      | undefined
  }
  mkdirSync(destinationDir, { recursive: true })
  const slug = parseGitHubSlug(diskManifest.repository)
  const releaseTag =
    env['VOWEN_RELEASE_TAG']?.trim() || `v${diskManifest.version}`
  const pinned = maybePinReadmeForPack(pkgDir, slug, releaseTag)
  try {
    runCommandChecked(
      'pnpm',
      [
        'pack',
        '--config.ignore-scripts=true',
        '--pack-destination',
        destinationDir,
      ],
      { cwd: pkgDir, env },
    )
  } finally {
    if (pinned.originalReadme !== undefined) {
      writeThroughMirrorLock(pinned.readmePath, pinned.originalReadme)
    }
  }
  const tarballPath = path.join(
    destinationDir,
    tarballFileName(diskManifest.name, diskManifest.version),
  )
  if (!existsSync(tarballPath) || statSync(tarballPath).size === 0) {
    throw new Error(
      `Expected non-empty tarball at "${tarballPath}" after pnpm pack in ${pkgDir}.`,
    )
  }
  const record = inspectPackedTarball(tarballPath, {
    name: diskManifest.name,
    version: diskManifest.version,
    pkgDir,
  })
  assertPackedReadmePinned(tarballPath, record, slug, pkgDir, env, {
    releaseTag,
    hadAssetRef: pinned.hadAssetRef,
  })
  return record
}

function assertPackedManifestMetadata(
  manifest: PackedManifest,
  tarballPath: string,
  expected: { name: string; version: string },
): void {
  if (
    manifest.name !== expected.name ||
    manifest.version !== expected.version
  ) {
    throw new Error(
      `Packed manifest identity mismatch in ${tarballPath}: saw ${manifest.name}@${manifest.version}, wanted ${expected.name}@${expected.version}.`,
    )
  }
  if (
    manifest.publishConfig?.access !== 'public' ||
    manifest.publishConfig?.provenance !== true
  ) {
    throw new Error(
      `${manifest.name}@${manifest.version} must declare publishConfig { access: "public", provenance: true }.`,
    )
  }
  const exportsObj =
    manifest.exports &&
    typeof manifest.exports === 'object' &&
    !Array.isArray(manifest.exports)
      ? (manifest.exports as Record<string, unknown>)
      : undefined
  if (!exportsObj || exportsObj['./package.json'] !== './package.json') {
    throw new Error(
      `${manifest.name}@${manifest.version} must export "./package.json": "./package.json".`,
    )
  }
}

function assertNoWorkspaceProtocol(manifest: PackedManifest): void {
  for (const sectionName of [
    'dependencies',
    'optionalDependencies',
    'peerDependencies',
  ] as const) {
    const section = manifest[sectionName]
    if (!section) {
      continue
    }
    for (const [dep, range] of Object.entries(section)) {
      if (range.startsWith('workspace:')) {
        throw new Error(
          `Packed ${manifest.name}@${manifest.version} retains unresolved workspace protocol in ${sectionName}.${dep}: "${range}".`,
        )
      }
    }
  }
}

function assertPackedEntrypoints(
  manifest: PackedManifest,
  entrySet: ReadonlySet<string>,
  tarballPath: string,
): void {
  if (manifest.main) {
    const mainRel = manifest.main.replace(/^\.\//u, '')
    if (!mainRel.endsWith('.cjs')) {
      throw new Error(
        `${manifest.name} main "${manifest.main}" must compile to explicit .cjs.`,
      )
    }
    if (!entrySet.has(`package/${mainRel}`)) {
      throw new Error(
        `${manifest.name} main "${manifest.main}" is missing from ${tarballPath}.`,
      )
    }
  }
  if (manifest.types) {
    const typesRel = manifest.types.replace(/^\.\//u, '')
    if (!typesRel.endsWith('.d.cts') && !typesRel.endsWith('.d.mts')) {
      throw new Error(
        `${manifest.name} types "${manifest.types}" must end in .d.cts or .d.mts.`,
      )
    }
    if (!entrySet.has(`package/${typesRel}`)) {
      throw new Error(
        `${manifest.name} types "${manifest.types}" is missing from ${tarballPath}.`,
      )
    }
  }
  const shippedExports: Array<{
    subpath: string
    condition: string
    target: string
  }> = []
  collectShippedExportTargets(manifest.exports, shippedExports)
  for (const exp of shippedExports) {
    if (exp.target.endsWith('.mts')) {
      throw new Error(
        `${manifest.name} export "${exp.subpath}" (${exp.condition}) points to .mts file "./${exp.target}" in published tarball.`,
      )
    }
    if (!entrySet.has(`package/${exp.target}`)) {
      throw new Error(
        `${manifest.name} export "${exp.subpath}" (${exp.condition}) target "./${exp.target}" is missing from ${tarballPath}.`,
      )
    }
  }
}

function assertPackedBins(
  manifest: PackedManifest,
  entrySet: ReadonlySet<string>,
  tarballPath: string,
  tarBin: string,
): void {
  const binEntries: Array<[string, string]> =
    typeof manifest.bin === 'string'
      ? [[manifest.name, manifest.bin]]
      : manifest.bin && typeof manifest.bin === 'object'
        ? Object.entries(manifest.bin)
        : []
  for (const [binName, rawTarget] of binEntries) {
    const binRel = rawTarget.replace(/^\.\//u, '')
    if (!binRel.endsWith('.cjs')) {
      throw new Error(
        `${manifest.name} bin "${binName}" ("${rawTarget}") must compile to explicit .cjs.`,
      )
    }
    const tarEntry = `package/${binRel}`
    if (!entrySet.has(tarEntry)) {
      throw new Error(
        `${manifest.name} bin "${binName}" ("${rawTarget}") is missing from ${tarballPath}.`,
      )
    }
    const binText = runCommandChecked(
      tarBin,
      ['-xOzf', tarballPath, tarEntry],
      { cwd: path.dirname(tarballPath) },
    )
    if (!binText.startsWith('#!/usr/bin/env node\n')) {
      throw new Error(
        `${manifest.name} bin "${binName}" ("${rawTarget}") must start with "#!/usr/bin/env node\\n".`,
      )
    }
    if (binText.includes('\r\n')) {
      throw new Error(
        `${manifest.name} bin "${binName}" ("${rawTarget}") contains CRLF line endings.`,
      )
    }
  }
}

export function assertPackedTarballClean(
  manifest: PackedManifest,
  entries: readonly string[],
  tarballPath: string,
): void {
  if (!hasRequiredFilesField(manifest)) {
    throw new Error(
      `${manifest.name}@${manifest.version} in ${tarballPath} must declare a non-empty package.json \`files\` array.`,
    )
  }
  const globEntries = findGlobFilesEntries(manifest.files)
  if (globEntries.length > 0) {
    throw new Error(
      `${manifest.name}@${manifest.version} in ${tarballPath} must not use globs or negations in \`files\`: ${globEntries.join(', ')}.`,
    )
  }
  const relEntries: string[] = []
  for (let i = 0, { length } = entries; i < length; i += 1) {
    const raw = entries[i]!
    if (raw.endsWith('/')) {
      continue
    }
    relEntries.push(raw.replace(/^package\//u, ''))
  }
  const bogus = findBogusPackEntries(relEntries, manifest.files, manifest)
  if (bogus.length > 0) {
    const preview = bogus
      .slice(0, 15)
      .map(b => `  [${b.category}] ${b.path} (${b.reason})`)
      .join('\n')
    throw new Error(
      `${manifest.name}@${manifest.version} tarball (${tarballPath}) contains ${bogus.length} bogus/disallowed file(s):\n${preview}`,
    )
  }
  const missing = findMissingEssentialRootFiles(relEntries)
  if (missing.length > 0) {
    throw new Error(
      `${manifest.name}@${manifest.version} tarball (${tarballPath}) is missing essential root file(s): ${missing.join(', ')}.`,
    )
  }
}

export function inspectPackedTarball(
  tarballPath: string,
  expected: { name: string; version: string; pkgDir: string },
): PackedTarballRecord {
  const tarBin = tarExecutable()
  const listing = runCommandChecked(tarBin, ['-tzf', tarballPath], {
    cwd: path.dirname(tarballPath),
  })
  const entries = listing.split(/\r?\n/u).map(normalizeTarEntry).filter(Boolean)
  const entrySet = new Set(entries)

  const manifestText = runCommandChecked(
    tarBin,
    ['-xOzf', tarballPath, 'package/package.json'],
    { cwd: path.dirname(tarballPath) },
  )
  const manifest = JSON.parse(manifestText) as PackedManifest

  assertPackedManifestMetadata(manifest, tarballPath, expected)
  assertNoWorkspaceProtocol(manifest)
  assertPackedEntrypoints(manifest, entrySet, tarballPath)
  assertPackedBins(manifest, entrySet, tarballPath, tarBin)
  assertPackedTarballClean(manifest, entries, tarballPath)

  return {
    name: manifest.name,
    version: manifest.version,
    pkgDir: expected.pkgDir,
    tarballPath,
    manifest,
    entries,
  }
}

function collectSmokeSpecs(records: readonly PackedTarballRecord[]): {
  readonly importSpecs: string[]
  readonly pkgJsonSpecs: string[]
} {
  const importSpecs: string[] = []
  const pkgJsonSpecs: string[] = []
  for (const record of records) {
    pkgJsonSpecs.push(`${record.name}/package.json`)
    const exportsField = record.manifest.exports
    if (
      !exportsField ||
      typeof exportsField !== 'object' ||
      Array.isArray(exportsField)
    ) {
      continue
    }
    for (const [subpath, target] of Object.entries(
      exportsField as Record<string, unknown>,
    )) {
      if (subpath === './package.json') {
        continue
      }
      const defaultTarget =
        typeof target === 'string'
          ? target
          : target && typeof target === 'object'
            ? (target as Record<string, unknown>)['default']
            : undefined
      if (typeof defaultTarget === 'string' && defaultTarget.endsWith('.cjs')) {
        const spec =
          subpath === '.' ? record.name : `${record.name}/${subpath.slice(2)}`
        importSpecs.push(spec)
      }
    }
  }
  return { importSpecs, pkgJsonSpecs }
}

function runConsumerImportSmoke(
  consumerDir: string,
  records: readonly PackedTarballRecord[],
): number {
  const { importSpecs, pkgJsonSpecs } = collectSmokeSpecs(records)
  const smokeRunnerPath = path.join(consumerDir, 'smoke.mjs')
  writeFileSync(
    smokeRunnerPath,
    [
      "import assert from 'node:assert/strict'",
      "import { createRequire } from 'node:module'",
      'const require = createRequire(import.meta.url)',
      `const pkgJsonSpecs = ${JSON.stringify(pkgJsonSpecs)}`,
      `const importSpecs = ${JSON.stringify(importSpecs)}`,
      'for (const spec of pkgJsonSpecs) {',
      '  const resolved = require.resolve(spec)',
      '  assert.ok(resolved.endsWith("package.json"), `failed to resolve ${spec}`)',
      '}',
      'for (const spec of importSpecs) {',
      '  const esmMod = await import(spec)',
      '  const cjsMod = require(spec)',
      '  const esmKeys = Object.keys(esmMod).filter(k => k !== "default" && k !== "module.exports").sort()',
      '  const cjsKeys = Object.keys(cjsMod).sort()',
      '  assert.ok(cjsKeys.length > 0, `CJS export surface empty for ${spec}`)',
      '  assert.ok(esmKeys.length > 0, `ESM named export surface empty for ${spec}`)',
      '  for (const key of cjsKeys) {',
      '    assert.ok(key in esmMod, `ESM import missing named export "${key}" for ${spec}`)',
      '  }',
      '}',
      'const cliScan = await import("./node_modules/@vowen/cli/dist/scripts/registry/npm/scan/run.cjs")',
      'assert.equal(typeof cliScan.preflightVowenScanAuth, "function")',
      'const purlMod = await import("@vowen/purl")',
      'assert.equal(purlMod.PackageURL.fromString("pkg:npm/%40vowen/cli@0.1.0").toString(), "pkg:npm/%40vowen/cli@0.1.0")',
      'const bomMod = await import("@vowen/bom")',
      'assert.ok(Array.isArray(bomMod.getSbomCapabilities().formats))',
      'const [coreScan, bunScan, aubeScan] = await Promise.all([import("@vowen/core-security-scanner"), import("@vowen/bun-security-scanner"), import("@vowen/aube-security-scanner")])',
      'assert.equal(bunScan.scanner, coreScan.scanner)',
      'assert.equal(aubeScan.scanner, coreScan.scanner)',
      'const primMod = await import("@vowen/prim")',
      'assert.equal(typeof primMod.lintSource, "function")',
      'console.log(JSON.stringify({ ok: true, checkedImports: importSpecs.length }))',
    ].join('\n') + '\n',
  )
  const importOut = runCommandChecked(process.execPath, [smokeRunnerPath], {
    cwd: consumerDir,
    env: { PATH: process.env['PATH'] ?? '' },
  })
  const parsed = JSON.parse(importOut.trim()) as {
    ok: boolean
    checkedImports: number
  }
  if (!parsed.ok) {
    throw new Error(`Consumer import smoke check failed: ${importOut}`)
  }
  return parsed.checkedImports
}

function createFakeNativeBin(tempRoot: string): string {
  const fakeBin = path.join(
    tempRoot,
    process.platform === 'win32' ? 'fake-bin.cmd' : 'fake-bin.sh',
  )
  if (process.platform === 'win32') {
    writeFileSync(fakeBin, '@echo off\r\necho ok:%*\r\n', 'utf8')
  } else {
    writeFileSync(fakeBin, '#!/bin/sh\necho "ok:$*"\nexit 0\n', 'utf8')
    chmodSync(fakeBin, 0o755)
  }
  return fakeBin
}

function resolvePackedBinRel(
  manifest: PackedManifest,
  binName: string,
): string | undefined {
  const binField = manifest.bin
  if (typeof binField === 'string') {
    return binField
  }
  if (binField && typeof binField === 'object') {
    return binField[binName]
  }
  return undefined
}

function runConsumerBinSmoke(
  tempRoot: string,
  consumerDir: string,
  nodeModulesDir: string,
  records: readonly PackedTarballRecord[],
): number {
  const fakeBin = createFakeNativeBin(tempRoot)
  const binSmokeSpecs: ReadonlyArray<{
    pkg: string
    bin: string
    args: readonly string[]
    env?: Record<string, string>
    expectStdout?: RegExp
  }> = [
    { pkg: '@vowen/cli', bin: 'vowen', args: ['--help'] },
    { pkg: '@vowen/cli', bin: 'vowen-mcp', args: ['--help'] },
    { pkg: '@vowen/bom', bin: 'vowen-bom', args: ['--help'] },
    { pkg: '@vowen/prim', bin: 'vowen-prim', args: ['--help'] },
    {
      pkg: '@vowen/guard',
      bin: 'vowen-guard',
      args: ['--probe'],
      env: { VOWEN_GUARD_BIN: fakeBin },
      expectStdout: /ok:--probe/u,
    },
    {
      pkg: '@vowen/guard',
      bin: 'vowen-purl-guard',
      args: ['--probe'],
      env: { VOWEN_GUARD_BIN: fakeBin },
      expectStdout: /ok:--probe/u,
    },
    {
      pkg: '@vowen/check',
      bin: 'vowen-scan',
      args: ['--probe'],
      env: { VOWEN_SCAN_BIN: fakeBin },
      expectStdout: /ok:--probe/u,
    },
    {
      pkg: '@vowen/check',
      bin: 'vowen-check-ctl',
      args: ['--probe'],
      env: { VOWEN_CHECK_CTL_BIN: fakeBin },
      expectStdout: /ok:--probe/u,
    },
  ]

  let checkedBins = 0
  const recordMap = new Map(records.map(r => [r.name, r]))
  for (const spec of binSmokeSpecs) {
    const rec = recordMap.get(spec.pkg)
    if (!rec) {
      continue
    }
    const binRel = resolvePackedBinRel(rec.manifest, spec.bin)
    if (!binRel) {
      throw new Error(`Missing bin "${spec.bin}" in packed ${spec.pkg}.`)
    }
    const binAbs = path.join(
      nodeModulesDir,
      ...spec.pkg.split('/'),
      binRel.replace(/^\.\//u, ''),
    )
    const stdout = runCommandChecked(process.execPath, [binAbs, ...spec.args], {
      cwd: consumerDir,
      env: { PATH: process.env['PATH'] ?? '', ...(spec.env ?? {}) },
    })
    if (spec.expectStdout && !spec.expectStdout.test(stdout)) {
      throw new Error(
        `Bin "${spec.bin}" (${spec.pkg}) output mismatch: expected ${spec.expectStdout}, got ${JSON.stringify(stdout)}`,
      )
    }
    checkedBins += 1
  }
  return checkedBins
}

function assertSingleDeclarationClosure(
  pkgName: string,
  pkgDir: string,
  relDts: string,
): void {
  const fullPath = path.join(pkgDir, relDts)
  const content = readFileSync(fullPath, 'utf8')
  if (content.startsWith('#!')) {
    throw new Error(
      `${pkgName} declaration "${relDts}" must not start with a shebang.`,
    )
  }
  const dirPosix = path.posix.dirname(relDts)
  for (const match of content.matchAll(DTS_SPECIFIER_RE)) {
    const spec = match[1]!
    if (/\.(?:mts|mjs|ts|js)$/u.test(spec)) {
      throw new Error(
        `${pkgName} declaration "${relDts}" retains unrewritten specifier "${spec}".`,
      )
    }
    if (spec.endsWith('.cjs')) {
      const targetRel = path.posix.normalize(
        path.posix.join(dirPosix, spec.replace(/\.cjs$/u, '.d.cts')),
      )
      if (
        targetRel.startsWith('../') ||
        !existsSync(path.join(pkgDir, targetRel))
      ) {
        throw new Error(
          `${pkgName} declaration "${relDts}" references missing declaration "${targetRel}".`,
        )
      }
    }
  }
}

function assertUnpackedDeclarations(
  nodeModulesDir: string,
  records: readonly PackedTarballRecord[],
): void {
  for (const record of records) {
    const pkgDir = path.join(nodeModulesDir, ...record.name.split('/'))
    for (const entry of record.entries) {
      if (!entry.startsWith('package/') || !entry.endsWith('.d.cts')) {
        continue
      }
      assertSingleDeclarationClosure(
        record.name,
        pkgDir,
        entry.slice('package/'.length),
      )
    }
  }
}

function assertUnpackedCliRuntimeScripts(
  consumerDir: string,
  nodeModulesDir: string,
  records: readonly PackedTarballRecord[],
): void {
  if (!records.some(r => r.name === '@vowen/cli')) {
    return
  }
  const cliDir = path.join(nodeModulesDir, '@vowen', 'cli')
  const jouetPath = path.join(cliDir, 'dist/scripts/setup/jouet.cjs')
  const verifierPath = path.join(
    cliDir,
    'dist/scripts/setup/vendor/packslip-verify.mjs',
  )
  const verifierBytes = readFileSync(verifierPath)
  const verifierHash = createHash('sha256').update(verifierBytes).digest('hex')
  if (verifierHash !== PACKSLIP_VERIFY_SHA256) {
    throw new Error(
      `Packed @vowen/cli packslip-verify.mjs SHA-256 mismatch: saw ${verifierHash}, wanted ${PACKSLIP_VERIFY_SHA256}.`,
    )
  }
  runCommandChecked(process.execPath, [jouetPath, '--help'], {
    cwd: consumerDir,
    env: { PATH: process.env['PATH'] ?? '' },
  })
  const verifierProbe = spawnSync(process.execPath, [verifierPath], {
    cwd: consumerDir,
    env: { PATH: process.env['PATH'] ?? '' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (
    verifierProbe.status !== 2 ||
    !/usage: node packslip-verify\.mjs/u.test(verifierProbe.stderr ?? '')
  ) {
    throw new Error(
      `Packed @vowen/cli packslip-verify.mjs failed usage probe (status ${verifierProbe.status}): ${verifierProbe.stderr || verifierProbe.stdout}`,
    )
  }
}

export function verifyNativeLeafTarball(record: PackedTarballRecord): void {
  const { manifest, entries, tarballPath } = record
  if (!Array.isArray(manifest.os) || manifest.os.length === 0) {
    throw new Error(`Native leaf ${manifest.name} is missing os constraint.`)
  }
  if (!Array.isArray(manifest.cpu) || manifest.cpu.length === 0) {
    throw new Error(`Native leaf ${manifest.name} is missing cpu constraint.`)
  }
  if (manifest.scripts && Object.keys(manifest.scripts).length > 0) {
    throw new Error(
      `Native leaf ${manifest.name} must not declare lifecycle scripts.`,
    )
  }
  const payloadEntries = entries.filter(
    entry => entry.startsWith('package/') && !isAlwaysIncludedRootFile(entry),
  )
  if (payloadEntries.length === 0) {
    throw new Error(
      `Native leaf ${manifest.name} (${tarballPath}) contains no binary payload.`,
    )
  }
}

export function verifyUnpackedWorkspaceArtifacts(
  records: readonly PackedTarballRecord[],
): { checkedImports: number; checkedBins: number } {
  const tarBin = tarExecutable()
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-artifact-smoke-'))
  try {
    const consumerDir = path.join(tempRoot, 'consumer')
    const nodeModulesDir = path.join(consumerDir, 'node_modules')
    mkdirSync(nodeModulesDir, { recursive: true })
    writeFileSync(
      path.join(consumerDir, 'package.json'),
      `${JSON.stringify({ name: 'vowen-consumer-smoke', private: true, type: 'module' }, null, 2)}\n`,
    )
    for (const record of records) {
      const destDir = path.join(nodeModulesDir, ...record.name.split('/'))
      mkdirSync(destDir, { recursive: true })
      runCommandChecked(
        tarBin,
        ['-xzf', record.tarballPath, '--strip-components=1', '-C', destDir],
        { cwd: tempRoot },
      )
    }
    assertUnpackedDeclarations(nodeModulesDir, records)
    assertUnpackedSecurityPatches(nodeModulesDir, records)
    const checkedImports = runConsumerImportSmoke(consumerDir, records)
    const checkedBins = runConsumerBinSmoke(
      tempRoot,
      consumerDir,
      nodeModulesDir,
      records,
    )
    assertUnpackedCliRuntimeScripts(consumerDir, nodeModulesDir, records)
    return { checkedImports, checkedBins }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

export function resolveOrderedWorkspacePackageDirs(
  repoRoot: string = REPO_ROOT,
): string[] {
  const plan = buildPublishPlan(repoRoot)
  const dirByName = new Map<string, string>()
  const packagesDir = path.join(repoRoot, 'packages')
  for (const dir of readdirSync(packagesDir).toSorted()) {
    const pkgDir = path.join(packagesDir, dir)
    const manifestPath = path.join(pkgDir, 'package.json')
    if (!existsSync(manifestPath)) {
      continue
    }
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name: string
    }
    dirByName.set(parsed.name, pkgDir)
  }
  const ordered: string[] = []
  for (const spec of plan.phase2WorkspacePackages) {
    const atIdx = spec.lastIndexOf('@')
    const name = spec.slice(0, atIdx)
    const pkgDir = dirByName.get(name)
    if (!pkgDir) {
      throw new Error(
        `Unable to map planned workspace package "${name}" to directory.`,
      )
    }
    ordered.push(pkgDir)
  }
  ordered.push(repoRoot)
  return ordered
}

export function packAndVerifyWorkspaceArtifacts(options?: {
  readonly repoRoot?: string | undefined
  readonly keepTarballsDir?: string | undefined
}): {
  readonly records: readonly PackedTarballRecord[]
  readonly checkedImports: number
  readonly checkedBins: number
} {
  const repoRoot = options?.repoRoot ?? REPO_ROOT
  const ownsTemp = !options?.keepTarballsDir
  const tarballsDir =
    options?.keepTarballsDir ??
    mkdtempSync(path.join(os.tmpdir(), 'vowen-pack-verify-'))
  try {
    const dirs = resolveOrderedWorkspacePackageDirs(repoRoot)
    const records: PackedTarballRecord[] = []
    for (const pkgDir of dirs) {
      records.push(packPackageTarball(pkgDir, tarballsDir))
    }
    const smoke = verifyUnpackedWorkspaceArtifacts(records)
    return {
      records,
      checkedImports: smoke.checkedImports,
      checkedBins: smoke.checkedBins,
    }
  } finally {
    if (ownsTemp) {
      rmSync(tarballsDir, { recursive: true, force: true })
    }
  }
}

export function main(): number {
  const logger = getScriptLogger()
  const args = getScriptArgs()
  const nativeDirArg = args.find(a => a.startsWith('--native-dir='))?.slice(13)

  if (nativeDirArg) {
    const nativeDir = path.resolve(REPO_ROOT, nativeDirArg)
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-pack-'))
    try {
      const pkgDirs = readdirSync(nativeDir)
        .toSorted()
        .map(name => path.join(nativeDir, name))
        .filter(dir => existsSync(path.join(dir, 'package.json')))
      for (const dir of pkgDirs) {
        verifyNativeLeafTarball(packPackageTarball(dir, tempDir))
      }
      logger.info(
        `[check:package-artifact] verified ${pkgDirs.length} staged native leaf tarball(s)`,
      )
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
    return 0
  }

  const result = packAndVerifyWorkspaceArtifacts({ repoRoot: REPO_ROOT })
  logger.info(
    `[check:package-artifact] verified ${result.records.length} tarball(s), ${result.checkedImports} ESM+CJS subpath export(s), and ${result.checkedBins} CLI bin(s) inside isolated node_modules/`,
  )
  return 0
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'Pack all publishable @vowen/* packages and @vowen/cli, inspect tarballs, and verify ESM/CJS imports and CLI bins inside an isolated temp node_modules/',
  help: 'Usage: node scripts/publish/check-package-artifact.mts [--native-dir=<dir>]',
  json: 'result',
  intents: [
    'verify package tarballs and exports',
    'check package artifact',
    'verify packed package tarball',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
