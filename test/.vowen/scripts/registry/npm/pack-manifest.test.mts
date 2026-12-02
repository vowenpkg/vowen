import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  danglingLifecycleScriptsFor,
  withPrunedPackManifest,
} from '../../../../../.vowen/scripts/registry/npm/pack-manifest.mts'
import { logger } from '../../../../../.vowen/scripts/registry/shared.mts'

function writePackageFiles(
  dir: string,
  manifestText: string,
  files: Record<string, string> = {},
): string {
  const manifestPath = path.join(dir, 'package.json')
  writeFileSync(manifestPath, manifestText)
  for (const [relPath, contents] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, contents)
  }
  return manifestPath
}

test('danglingLifecycleScriptsFor detects missing and uncovered lifecycle script targets', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dangling-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writePackageFiles(dir, '{}', {
    'dist/setup.mjs': 'console.log(1)\n',
    'scripts/repo-only.mjs': 'console.log(2)\n',
  })

  const dangling = danglingLifecycleScriptsFor(
    {
      files: ['dist'],
      scripts: {
        install: 'node dist/setup.mjs',
        postinstall: 'node scripts/missing.mjs',
        preinstall: 'node scripts/repo-only.mjs',
        test: 'node scripts/repo-only.mjs',
      },
    },
    dir,
  )
  assert.deepEqual(dangling, [
    {
      command: 'node scripts/missing.mjs',
      missing: ['scripts/missing.mjs'],
      name: 'postinstall',
    },
    {
      command: 'node scripts/repo-only.mjs',
      missing: ['scripts/repo-only.mjs'],
      name: 'preinstall',
    },
  ])
})

test('withPrunedPackManifest runs fn untouched when package.json is missing or has nothing to prune', async t => {
  const missingDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-manifest-miss-'))
  t.after(() => rmSync(missingDir, { recursive: true, force: true }))
  assert.equal(
    await withPrunedPackManifest(missingDir, async () => 'missing-ok'),
    'missing-ok',
  )

  const cleanDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-manifest-clean-'))
  t.after(() => rmSync(cleanDir, { recursive: true, force: true }))
  const cleanJson = JSON.stringify(
    {
      exports: {
        '.': {
          import: './dist/index.js',
          source: './dist/source.js',
        },
        './non-rel': {
          source: 'bare-specifier',
        },
        './scalar': null,
      },
      files: ['dist'],
      name: 'clean-pkg',
      scripts: {
        install: 'node dist/install.js',
      },
    },
    null,
    2,
  )
  const manifestPath = writePackageFiles(cleanDir, cleanJson, {
    'dist/index.js': 'export {}\n',
    'dist/install.js': 'console.log(1)\n',
    'dist/source.js': 'export {}\n',
  })

  const result = await withPrunedPackManifest(cleanDir, async () => {
    assert.equal(readFileSync(manifestPath, 'utf8'), cleanJson)
    return 'clean-ok'
  })
  assert.equal(result, 'clean-ok')
  assert.equal(readFileSync(manifestPath, 'utf8'), cleanJson)
})

test('withPrunedPackManifest strips dangling lifecycle scripts and restores original bytes on success, error, and readonly mode', async t => {
  const warnings: string[] = []
  t.mock.method(logger, 'warn', (msg: string) => {
    warnings.push(msg)
  })

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-manifest-scripts-'))
  t.after(() => {
    try {
      chmodSync(path.join(dir, 'package.json'), 0o644)
    } catch {
      // Ignore missing manifest during cleanup.
    }
    rmSync(dir, { recursive: true, force: true })
  })

  const original = `${JSON.stringify(
    {
      files: ['dist'],
      name: 'script-pkg',
      scripts: {
        install: 'node dist/ok.js',
        preinstall: 'node scripts/only-repo.js',
        test: 'node scripts/only-repo.js',
      },
    },
    null,
    2,
  )}\n`
  const manifestPath = writePackageFiles(dir, original, {
    'dist/ok.js': 'console.log(1)\n',
    'scripts/only-repo.js': 'console.log(2)\n',
  })
  chmodSync(manifestPath, 0o444)

  await withPrunedPackManifest(dir, async () => {
    const inside = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      scripts: Record<string, string>
    }
    assert.deepEqual(inside.scripts, {
      install: 'node dist/ok.js',
      test: 'node scripts/only-repo.js',
    })
  })
  assert.equal(readFileSync(manifestPath, 'utf8'), original)
  assert.equal(statSync(manifestPath).mode & 0o777, 0o444)
  assert.equal(warnings.length, 1)
  assert.match(
    warnings[0]!,
    /stripping repo-only lifecycle script "preinstall"/u,
  )

  await assert.rejects(
    () =>
      withPrunedPackManifest(dir, async () => {
        throw new Error('pack failed')
      }),
    /pack failed/u,
  )
  assert.equal(readFileSync(manifestPath, 'utf8'), original)
  assert.equal(statSync(manifestPath).mode & 0o777, 0o444)
})

test('withPrunedPackManifest prunes unshipped source export targets across objects, arrays, and wildcards', async t => {
  const warnings: string[] = []
  t.mock.method(logger, 'warn', (msg: string) => {
    warnings.push(msg)
  })

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-manifest-exports-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const original = `${JSON.stringify(
    {
      exports: {
        '.': {
          import: './dist/index.js',
          source: './src/index.ts',
        },
        './nested-partial': {
          source: {
            import: './src/missing.ts',
            require: './dist/kept.cjs',
          },
        },
        './nested-empty': {
          default: './dist/index.js',
          source: {
            import: './src/index.ts',
          },
        },
        './arr-partial': {
          source: ['./src/index.ts', './dist/kept.cjs'],
        },
        './arr-empty': {
          default: './dist/index.js',
          source: ['./src/index.ts'],
        },
        './outer-arr': [
          './dist/index.js',
          {
            default: './dist/kept.cjs',
            source: './src/index.ts',
          },
        ],
        './wildcard-dropped': {
          default: './dist/index.js',
          source: './src/*.ts',
        },
        './wildcard-kept': {
          source: './dist/*.js',
        },
      },
      files: ['dist', 'dist/*.js'],
      name: 'exports-pkg',
    },
    null,
    2,
  )}\n`

  const manifestPath = writePackageFiles(dir, original, {
    'dist/index.js': 'export {}\n',
    'dist/kept.cjs': 'module.exports = {}\n',
    'src/index.ts': 'export {}\n',
  })

  await withPrunedPackManifest(dir, async () => {
    const pruned = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      exports: Record<string, unknown>
    }
    assert.deepEqual(pruned.exports, {
      '.': {
        import: './dist/index.js',
      },
      './nested-partial': {
        source: {
          require: './dist/kept.cjs',
        },
      },
      './nested-empty': {
        default: './dist/index.js',
      },
      './arr-partial': {
        source: ['./dist/kept.cjs'],
      },
      './arr-empty': {
        default: './dist/index.js',
      },
      './outer-arr': [
        './dist/index.js',
        {
          default: './dist/kept.cjs',
        },
      ],
      './wildcard-dropped': {
        default: './dist/index.js',
      },
      './wildcard-kept': {
        source: './dist/*.js',
      },
    })
  })

  assert.equal(readFileSync(manifestPath, 'utf8'), original)
  assert.equal(warnings.length, 7)
  assert.match(warnings[0]!, /stripping unshipped "source" export target/u)
})
