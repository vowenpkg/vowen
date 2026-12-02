#!/usr/bin/env node
// max-file-lines: build-pipeline: cohesive distribution bundler, static asset sync, and external-import verifier.
import { execFile as execFileCb } from 'node:child_process'
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { builtinModules, createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { rolldown } from 'rolldown'

import { directCjsCalls } from '../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'
import { isMainModule } from '../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../.vowen/scripts/process/main/run.mts'

const execFileAsync = promisify(execFileCb)
const scriptPath = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(scriptPath), '../..')
const outputDirectory = process.env.VOWEN_DIST_DIR
  ? path.resolve(process.env.VOWEN_DIST_DIR)
  : path.join(root, 'dist')
const require = createRequire(import.meta.url)
const COPY_FLAGS = constants.COPYFILE_FICLONE

function latestTreeMtime(target) {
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
    const m = entry.isDirectory()
      ? latestTreeMtime(full)
      : statSync(full).mtimeMs
    if (m > newest) {
      newest = m
    }
  }
  return newest
}

async function runPreDistBuilds(force) {
  const mtime = rel =>
    existsSync(path.join(root, rel))
      ? statSync(path.join(root, rel)).mtimeMs
      : 0
  const runCmd = (cmd, args) =>
    execFileAsync(cmd, args, { cwd: root, maxBuffer: 16 * 1024 * 1024 })
  await Promise.all([
    (async () => {
      const schemaMtime = Math.max(
        mtime('src/vowen/config.schema.json'),
        mtime('pnpm-lock.yaml'),
      )
      const valMtime = mtime('src/vowen/config.validator.mts')
      if (
        !force &&
        valMtime >= schemaMtime &&
        valMtime > 0 &&
        mtime('src/vowen/config.validator.d.mts') > 0
      ) {
        return
      }
      const ataArgs = [
        'compile',
        'src/vowen/config.schema.json',
        '--output',
        'src/vowen/config.validator.mts',
        '--name',
        'VowenConfig',
        '--strict-schema',
        '--no-source',
      ]
      await runCmd(path.join(root, 'node_modules/.bin/ata'), ataArgs)
      await copyFile(
        path.join(root, 'src/vowen/config.validator.d.ts'),
        path.join(root, 'src/vowen/config.validator.d.mts'),
      )
      await runCmd(path.join(root, 'node_modules/.bin/oxfmt'), [
        'src/vowen/config.validator.mts',
        'src/vowen/config.validator.d.mts',
        'src/vowen/config.validator.d.ts',
      ])
    })(),
    (async () => {
      const primDepMtime = mtime('packages/prim/build/dependencies.json')
      const primInputMtime = Math.max(
        latestTreeMtime(path.join(root, 'packages/prim/bin')),
        latestTreeMtime(path.join(root, 'packages/prim/src')),
        latestTreeMtime(path.join(root, 'packages/prim/lib')),
        mtime('scripts/catalog/build-prim.mts'),
        mtime('pnpm-lock.yaml'),
      )
      if (force || primDepMtime < primInputMtime || primDepMtime === 0) {
        const primArgs = [path.join(root, 'scripts/catalog/build-prim.mts')]
        if (force) {
          primArgs.push('--force')
        }
        await runCmd(process.execPath, primArgs)
      }
      const manifestMtime = mtime('src/vowen/catalog/manifest.json')
      const depMtime = Math.max(
        mtime('packages/prim/build/dependencies.json'),
        mtime('packages/prim/archive.json'),
        mtime('scripts/catalog/index/cli.mts'),
      )
      if (force || manifestMtime < depMtime || manifestMtime === 0) {
        await runCmd(process.execPath, [
          path.join(root, 'scripts/catalog/index/cli.mts'),
        ])
        await runCmd(path.join(root, 'node_modules/.bin/oxfmt'), [
          '--config',
          '.oxfmtrc.json',
          'src/vowen/catalog/manifest.json',
        ])
      }
    })(),
    import('./vpg/action.mts').then(m =>
      m.buildPurlGuardAction({ root, force }),
    ),
    import('../../packages/check/codify/build-bundle.mts').then(m => {
      const res = m.buildCodeIsLawBundle(root, { force })
      if (!res.ok) {
        throw new Error(res.reason || 'code-is-law bundle failed')
      }
    }),
  ])
  const { buildAllWorkspacePackages } = await import('./packages.mts')
  await buildAllWorkspacePackages(root)
}

function findPackageMetadata(name) {
  let directory = path.dirname(require.resolve(name))
  while (true) {
    const packageFile = path.join(directory, 'package.json')
    try {
      const parsed = JSON.parse(readFileSync(packageFile, 'utf8'))
      if (parsed.name === name) {
        return { directory, version: parsed.version }
      }
    } catch {}
    const parent = path.dirname(directory)
    if (parent === directory) {
      throw new Error(`Cannot locate package metadata for ${name}`)
    }
    directory = parent
  }
}

async function syncFile(src, dst, dstExisted, dstIsSymlink = false) {
  if (dstExisted) {
    if (dstIsSymlink) {
      await rm(dst, { force: true })
    } else {
      const [srcStat, dstStat] = await Promise.all([
        lstat(src),
        lstat(dst).catch(() => undefined),
      ])
      if (
        dstStat &&
        dstStat.isFile() &&
        !dstStat.isSymbolicLink() &&
        srcStat.size === dstStat.size &&
        Math.abs(srcStat.mtimeMs - dstStat.mtimeMs) < 1
      ) {
        return
      }
      if (dstStat && (dstStat.isDirectory() || dstStat.isSymbolicLink())) {
        await rm(dst, { recursive: true, force: true })
      }
      await copyFile(src, dst, COPY_FLAGS)
      await utimes(dst, srcStat.atime, srcStat.mtime)
      return
    }
  }
  const srcStat = await lstat(src)
  await copyFile(src, dst, COPY_FLAGS)
  await utimes(dst, srcStat.atime, srcStat.mtime)
}

const SKIPPED_PACKAGE_COPY_DIRS = new Set([
  'dist',
  'node_modules',
  'target',
  'test',
  'tests',
])

function syncDirectoryEntry(
  entry,
  srcPath,
  dstPath,
  existing,
  skipSymlinks,
  skipDirs,
  entryRel,
  requiredFiles,
  requiredDirs,
  inSkippedDir,
) {
  if (entry.isDirectory()) {
    const existingDir = Boolean(existing?.isDirectory())
    const nextInSkippedDir = inSkippedDir || Boolean(skipDirs?.has(entry.name))
    if (existing && !existingDir) {
      return rm(dstPath, { recursive: true, force: true }).then(() =>
        syncDirectory(
          srcPath,
          dstPath,
          skipSymlinks,
          false,
          skipDirs,
          entryRel,
          requiredFiles,
          requiredDirs,
          nextInSkippedDir,
        ),
      )
    }
    return syncDirectory(
      srcPath,
      dstPath,
      skipSymlinks,
      existingDir,
      skipDirs,
      entryRel,
      requiredFiles,
      requiredDirs,
      nextInSkippedDir,
    )
  }
  if (entry.isFile()) {
    return syncFile(
      srcPath,
      dstPath,
      Boolean(existing),
      Boolean(existing?.isSymbolicLink()),
    )
  }
  if (entry.isSymbolicLink()) {
    // Non-skipped symlink: fall back to direct copy of target file/dir.
    return rm(dstPath, { recursive: true, force: true }).then(() =>
      copyFile(srcPath, dstPath, COPY_FLAGS),
    )
  }
  return undefined
}

function shouldSkipSyncEntry(entry, entryRel, options) {
  if (options.skipSymlinks && entry.isSymbolicLink()) {
    return true
  }
  const isRequiredDir =
    entry.isDirectory() && Boolean(options.requiredDirs?.has(entryRel))
  const isRequiredFile =
    entry.isFile() && Boolean(options.requiredFiles?.has(entryRel))
  if (options.inSkippedDir) {
    return !isRequiredDir && !isRequiredFile
  }
  if (entry.isDirectory() && options.skipDirs?.has(entry.name)) {
    return !isRequiredDir
  }
  if (
    options.skipDirs !== undefined &&
    entry.isFile() &&
    /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(entry.name)
  ) {
    return !isRequiredFile
  }
  return false
}

async function syncDirectory(
  srcDir,
  dstDir,
  skipSymlinks,
  dstExisted,
  skipDirs = undefined,
  relPrefix = '',
  requiredFiles = undefined,
  requiredDirs = undefined,
  inSkippedDir = false,
) {
  await mkdir(dstDir, { recursive: true })
  const [srcEntries, dstEntries] = await Promise.all([
    readdir(srcDir, { withFileTypes: true }),
    dstExisted
      ? readdir(dstDir, { withFileTypes: true }).catch(() => [])
      : Promise.resolve([]),
  ])
  const dstMap = new Map(dstEntries.map(entry => [entry.name, entry]))
  const keepNames = new Set()
  const tasks = []
  const skipOptions = {
    skipSymlinks,
    skipDirs,
    requiredFiles,
    requiredDirs,
    inSkippedDir,
  }

  for (const entry of srcEntries) {
    const entryRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    if (shouldSkipSyncEntry(entry, entryRel, skipOptions)) {
      continue
    }
    keepNames.add(entry.name)
    const task = syncDirectoryEntry(
      entry,
      path.join(srcDir, entry.name),
      path.join(dstDir, entry.name),
      dstMap.get(entry.name),
      skipSymlinks,
      skipDirs,
      entryRel,
      requiredFiles,
      requiredDirs,
      inSkippedDir,
    )
    if (task) {
      tasks.push(task)
    }
  }

  for (const entry of dstEntries) {
    if (!keepNames.has(entry.name)) {
      tasks.push(
        rm(path.join(dstDir, entry.name), { recursive: true, force: true }),
      )
    }
  }

  await Promise.all(tasks)
}

async function pruneGeneratedTree(baseDir, relPrefix, expectedFiles) {
  let entries
  try {
    entries = await readdir(baseDir, { withFileTypes: true })
  } catch {
    return
  }
  const tasks = []
  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    const full = path.join(baseDir, entry.name)
    if (entry.isDirectory()) {
      const prefix = `${rel}/`
      let hasExpected = false
      for (const file of expectedFiles) {
        if (file.startsWith(prefix)) {
          hasExpected = true
          break
        }
      }
      if (!hasExpected) {
        tasks.push(rm(full, { recursive: true, force: true }))
      } else {
        tasks.push(pruneGeneratedTree(full, rel, expectedFiles))
      }
    } else if (!expectedFiles.has(rel)) {
      tasks.push(rm(full, { force: true }))
    }
  }
  await Promise.all(tasks)
}

async function pruneUnknownEntries(dir, allowed) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  await Promise.all(
    entries
      .filter(entry => !allowed.has(entry.name))
      .map(entry =>
        rm(path.join(dir, entry.name), { recursive: true, force: true }),
      ),
  )
}

export async function main(args = process.argv.slice(2)) {
  if (args.includes('--all')) {
    await runPreDistBuilds(args.includes('--force'))
  }

  const existingOutputStat = lstatSync(outputDirectory, {
    throwIfNoEntry: false,
  })
  if (existingOutputStat?.isSymbolicLink()) {
    throw new Error('Refusing to replace a symlink at dist/')
  }
  const outputExisted = Boolean(existingOutputStat?.isDirectory())
  if (existingOutputStat && !outputExisted) {
    await rm(outputDirectory, { recursive: true, force: true })
  }
  mkdirSync(outputDirectory, { recursive: true })

  const packageDirs = [
    'packages/prim',
    'packages/ai',
    'packages/pasta',
    'packages/check',
    'packages/lint',
    'packages/fmt',
    'packages/ship',
  ]
  const catalogSource = path.join(root, 'src/vowen/catalog')
  const catalogManifest = JSON.parse(
    readFileSync(path.join(catalogSource, 'manifest.json'), 'utf8'),
  )
  const manifestRequiredFiles = new Set()
  const manifestRequiredDirs = new Set()
  for (const entry of catalogManifest.entries ?? []) {
    for (const source of Object.keys(entry.files ?? {})) {
      manifestRequiredFiles.add(source)
      let dir = path.posix.dirname(source)
      while (dir && dir !== '.' && !manifestRequiredDirs.has(dir)) {
        manifestRequiredDirs.add(dir)
        dir = path.posix.dirname(dir)
      }
    }
  }

  const optiqueMeta = findPackageMetadata('@optique/core')
  const mcpServerMeta = findPackageMetadata('@modelcontextprotocol/server')
  const mcpClientMeta = findPackageMetadata('@modelcontextprotocol/client')

  const expectedTopLevel = new Set([
    'bin',
    'chunks',
    'scripts',
    'src',
    'packages',
    'bundles',
    'config.schema.json',
    'LICENSE',
    'optique.LICENSE',
    'modelcontextprotocol.LICENSE',
    'distribution.json',
  ])

  const staticFileCopies = [
    [path.join(root, 'src/vowen/config.schema.json'), 'config.schema.json'],
    [path.join(root, 'LICENSE'), 'LICENSE'],
    [path.join(optiqueMeta.directory, 'LICENSE'), 'optique.LICENSE'],
    [
      path.join(mcpServerMeta.directory, 'LICENSE'),
      'modelcontextprotocol.LICENSE',
    ],
  ]

  const staticSyncPromise = (async () => {
    const tasks = [
      syncDirectory(
        catalogSource,
        path.join(outputDirectory, 'src/vowen/catalog'),
        false,
        outputExisted,
      ),
      syncDirectory(
        path.join(root, 'bundles'),
        path.join(outputDirectory, 'bundles'),
        false,
        outputExisted,
      ),
      ...staticFileCopies.map(([src, dst]) =>
        syncFile(src, path.join(outputDirectory, dst), outputExisted),
      ),
      ...packageDirs.map(pkg =>
        syncDirectory(
          path.join(root, pkg),
          path.join(outputDirectory, pkg),
          true,
          outputExisted,
          SKIPPED_PACKAGE_COPY_DIRS,
          pkg,
          manifestRequiredFiles,
          manifestRequiredDirs,
        ),
      ),
    ]
    if (outputExisted) {
      tasks.push(
        pruneUnknownEntries(outputDirectory, expectedTopLevel),
        pruneUnknownEntries(
          path.join(outputDirectory, 'packages'),
          new Set(packageDirs.map(pkg => path.basename(pkg))),
        ),
      )
    }
    await Promise.all(tasks)
  })()
  // Avoid unhandled rejection if rolldown or import validation throws first.
  staticSyncPromise.catch(() => undefined)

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
      // This is loaded by the npm approval workflow from the installed
      // distribution. Keep it in the graph so its SDK and local helpers ship
      // inline instead of relying on the repository's node_modules.
      'scripts/registry/npm/scan/run': path.join(
        root,
        '.vowen/scripts/registry/npm/scan/run.mts',
      ),
    },
    platform: 'node',
    plugins: [directCjsCalls()],
    external: id =>
      id.startsWith('@opentui/') ||
      id === 'solid-js' ||
      id.startsWith('solid-js/'),
  })
  let outputs
  try {
    // Single-byte ASCII + JSDoc stripping per nodejs/undici#6366 (keeps V8 on
    // the 1-byte Latin-1 script path and avoids V8 dictionary-mode __name()).
    ;({ output: outputs } = await bundle.generate({
      charset: 'ascii',
      comments: {
        annotation: true,
        jsdoc: false,
        legal: true,
      },
      dir: outputDirectory,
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

  const binEntries = new Set([
    'bin/vowen.cjs',
    'bin/vowen-mcp.cjs',
    'bin/vowen-daemon.cjs',
  ])
  const outputFiles = new Set()
  const chunkDirs = new Set()
  for (const chunk of outputs) {
    if (chunk.type !== 'chunk') {
      throw new Error(`Unexpected distribution asset: ${chunk.fileName}`)
    }
    if (/(?:^|[^\w$])(?:var|const|let|function)\s+__name\b/u.test(chunk.code)) {
      throw new Error(
        `Distribution chunk ${chunk.fileName} contains __name() helper (V8 dictionary-mode deopt; see nodejs/undici#6366)`,
      )
    }
    outputFiles.add(chunk.fileName)
    chunkDirs.add(path.dirname(path.join(outputDirectory, chunk.fileName)))
  }
  const packslipVerifyRel = 'scripts/setup/vendor/packslip-verify.mjs'
  const packslipVerifyDst = path.join(outputDirectory, packslipVerifyRel)
  outputFiles.add(packslipVerifyRel)
  chunkDirs.add(path.dirname(packslipVerifyDst))
  await Promise.all([...chunkDirs].map(dir => mkdir(dir, { recursive: true })))
  await Promise.all([
    syncFile(
      path.join(root, 'scripts/setup/vendor/packslip-verify.mts'),
      packslipVerifyDst,
      outputExisted,
    ),
    ...outputs.map(async chunk => {
      const file = path.join(outputDirectory, chunk.fileName)
      let code = chunk.code.replace(/\r\n/gu, '\n')
      if (
        binEntries.has(chunk.fileName) &&
        !code.startsWith('#!/usr/bin/env node\n')
      ) {
        code = `#!/usr/bin/env node\n${code}`
      }
      if (outputExisted) {
        const existing = await readFile(file, 'utf8').catch(() => undefined)
        if (existing === code) {
          return
        }
      }
      await writeFile(file, code)
    }),
  ])
  if (outputExisted) {
    await Promise.all([
      pruneGeneratedTree(path.join(outputDirectory, 'bin'), 'bin', outputFiles),
      pruneGeneratedTree(
        path.join(outputDirectory, 'chunks'),
        'chunks',
        outputFiles,
      ),
      pruneGeneratedTree(
        path.join(outputDirectory, 'scripts'),
        'scripts',
        outputFiles,
      ),
    ])
  }
  await Promise.all(
    [...binEntries].map(entry =>
      chmod(path.join(outputDirectory, entry), 0o755),
    ),
  )

  const externalImports = new Set()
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

  const distributionJson =
    JSON.stringify(
      {
        schemaVersion: 1,
        dependencies: {
          '@optique/core': optiqueMeta.version,
          '@modelcontextprotocol/client': mcpClientMeta.version,
          '@modelcontextprotocol/server': mcpServerMeta.version,
        },
      },
      null,
      2,
    ) + '\n'

  await Promise.all([
    staticSyncPromise,
    writeFile(
      path.join(outputDirectory, 'distribution.json'),
      distributionJson,
    ),
  ])

  console.log(
    `Built Vowen distribution in ${path.relative(root, outputDirectory)}`,
  )
  return 0
}

export const SCRIPT_META: ScriptMeta = {
  describe:
    'Build Vowen distribution bundles (dist/bin, dist/chunks, dist/scripts) and optionally run pre-dist package builds',
  help: 'Usage: node scripts/build/dist.mts [--all] [--force] [--json]',
  json: 'result',
  intents: [
    'build dist bundles',
    'build vowen distribution',
    'build dist bundles and check package artifact',
  ],
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(process.argv.slice(2)), SCRIPT_META)
}
