import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { getDefaultLogger } from '../../../../.vowen/scripts/logger/default.mts'
import {
  listManifestFiles,
  loadManifestTree,
  readManifest,
  resolveManifestRoot,
} from '../../../../.vowen/scripts/lockstep/manifest.mts'

class ExitError extends Error {
  readonly code: number | undefined
  constructor(code: number | undefined) {
    super(`process.exit(${code})`)
    this.code = code
  }
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lockstep-manifest-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function mockExitAndLogger(t: test.TestContext): {
  errors: string[]
  fails: string[]
} {
  const errors: string[] = []
  const fails: string[] = []
  const logger = getDefaultLogger()
  t.mock.method(logger, 'error', (msg: unknown) => {
    errors.push(String(msg))
    return logger
  })
  t.mock.method(logger, 'fail', (msg: unknown) => {
    fails.push(String(msg))
    return logger
  })
  t.mock.method(process, 'exit', ((code?: number | string | null) => {
    throw new ExitError(typeof code === 'number' ? code : undefined)
  }) as typeof process.exit)
  return { errors, fails }
}

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)

test('readManifest parses valid manifests and exits 1 on missing, invalid JSON, or schema errors', t => {
  const dir = makeTempDir(t)
  const { errors, fails } = mockExitAndLogger(t)

  const missingPath = path.join(dir, 'missing.json')
  assert.throws(
    () => readManifest(missingPath),
    (err: unknown) => err instanceof ExitError && err.code === 1,
  )
  assert.equal(errors[0], `lockstep: manifest not found at ${missingPath}`)

  const badJsonPath = path.join(dir, 'bad.json')
  writeFileSync(badJsonPath, '{not json')
  assert.throws(
    () => readManifest(badJsonPath),
    (err: unknown) => err instanceof ExitError && err.code === 1,
  )
  assert.equal(errors[1], `lockstep: could not parse ${badJsonPath}`)
  assert.equal(fails.length, 1)

  const badRootSchemaPath = path.join(dir, 'bad-root-schema.json')
  writeFileSync(badRootSchemaPath, JSON.stringify({ area: 'x' }))
  assert.throws(
    () => readManifest(badRootSchemaPath),
    (err: unknown) => err instanceof ExitError && err.code === 1,
  )
  assert.equal(
    errors[2],
    `lockstep: schema validation failed for ${badRootSchemaPath}`,
  )
  assert.ok(fails.some(line => line.includes('<root>:')))

  const badNestedSchemaPath = path.join(dir, 'bad-nested-schema.json')
  writeFileSync(
    badNestedSchemaPath,
    JSON.stringify({
      rows: [
        {
          deviations: ['one'],
          forked_at_sha: 'short',
          id: 'bad-row',
          kind: 'file-fork',
          local: 'a.ts',
          upstream: 'u',
          upstream_path: 'b.ts',
        },
      ],
    }),
  )
  assert.throws(
    () => readManifest(badNestedSchemaPath),
    (err: unknown) => err instanceof ExitError && err.code === 1,
  )
  assert.ok(fails.some(line => line.includes('rows.')))

  const validPath = path.join(dir, 'valid.json')
  writeFileSync(validPath, JSON.stringify({ rows: [] }))
  assert.deepEqual(readManifest(validPath), { rows: [] })
})

test('resolveManifestRoot prefers root lockstep.json over segregated config and falls back', t => {
  const emptyDir = makeTempDir(t)
  assert.equal(
    resolveManifestRoot(emptyDir),
    path.join(emptyDir, '.config', 'repo', 'lockstep.json'),
  )

  const segregatedDir = makeTempDir(t)
  const segregatedPath = path.join(
    segregatedDir,
    '.config',
    'repo',
    'lockstep.json',
  )
  mkdirSync(path.dirname(segregatedPath), { recursive: true })
  writeFileSync(segregatedPath, JSON.stringify({ rows: [] }))
  assert.equal(resolveManifestRoot(segregatedDir), segregatedPath)

  const bothDir = makeTempDir(t)
  const rootPath = path.join(bothDir, 'lockstep.json')
  const bothSegregatedPath = path.join(
    bothDir,
    '.config',
    'repo',
    'lockstep.json',
  )
  mkdirSync(path.dirname(bothSegregatedPath), { recursive: true })
  writeFileSync(bothSegregatedPath, JSON.stringify({ rows: [] }))
  writeFileSync(rootPath, JSON.stringify({ rows: [] }))
  assert.equal(resolveManifestRoot(bothDir), rootPath)
})

test('listManifestFiles returns root and resolved include paths', t => {
  const dir = makeTempDir(t)
  const noIncludesPath = path.join(dir, 'single.json')
  writeFileSync(noIncludesPath, JSON.stringify({ rows: [] }))
  assert.deepEqual(listManifestFiles(noIncludesPath), [noIncludesPath])

  const rootPath = path.join(dir, 'root.json')
  writeFileSync(
    rootPath,
    JSON.stringify({
      includes: ['./sub/a.json', 'b.json'],
      rows: [],
    }),
  )
  assert.deepEqual(listManifestFiles(rootPath), [
    rootPath,
    path.resolve(dir, './sub/a.json'),
    path.resolve(dir, 'b.json'),
  ])
})

function getPinnedSha(
  rows: ReadonlyArray<{ id: string; kind: string; pinned_sha?: string }>,
  id: string,
): string | undefined {
  const found = rows.find(row => row.id === id)
  return found?.kind === 'version-pin' ? found.pinned_sha : undefined
}

test('loadManifestTree merges areas, overrides maps, and fills missing version-pin SHAs from .gitmodules', t => {
  const dir = makeTempDir(t)
  const subDir = path.join(dir, 'sub')
  mkdirSync(subDir, { recursive: true })

  writeFileSync(
    path.join(dir, '.gitmodules'),
    [
      '[submodule "sub-a"]',
      '\tpath = upstream/a',
      `\tref = ${SHA_A}`,
      '[submodule "sub-b"]',
      '\tpath = upstream/b',
      `\tref = ${SHA_B}`,
      '',
    ].join('\n'),
  )

  const sub1Path = path.join(subDir, 'lockstep-acorn.json')
  writeFileSync(
    sub1Path,
    JSON.stringify({
      rows: [
        {
          id: 'pin-derived',
          kind: 'version-pin',
          upgrade_policy: 'track-latest',
          upstream: 'a',
        },
        {
          id: 'pin-legacy',
          kind: 'version-pin',
          pinned_sha: SHA_C,
          upgrade_policy: 'locked',
          upstream: 'b',
        },
      ],
      sites: {
        shared: { path: 'sub/shared' },
        ts: { language: 'typescript', path: 'packages/ts' },
      },
      upstreams: {
        a: { repo: 'https://github.com/org/a', submodule: 'upstream/a' },
        shared: {
          repo: 'https://github.com/org/sub-shared',
          submodule: 'upstream/sub-shared',
        },
      },
    }),
  )

  const sub2Path = path.join(subDir, 'custom.json')
  writeFileSync(
    sub2Path,
    JSON.stringify({
      area: 'explicit-area',
      rows: [
        {
          deviations: ['local tweak'],
          forked_at_sha: SHA_A,
          id: 'fork-one',
          kind: 'file-fork',
          local: 'src/fork.mts',
          upstream: 'a',
          upstream_path: 'src/orig.mts',
        },
        {
          id: 'pin-dangling-upstream',
          kind: 'version-pin',
          upgrade_policy: 'locked',
          upstream: 'unknown-alias',
        },
        {
          id: 'pin-missing-gitmodules',
          kind: 'version-pin',
          upgrade_policy: 'locked',
          upstream: 'unlisted',
        },
      ],
    }),
  )

  const rootPath = path.join(dir, 'lockstep.json')
  writeFileSync(
    rootPath,
    JSON.stringify({
      includes: ['sub/lockstep-acorn.json', 'sub/custom.json'],
      rows: [],
      sites: {
        shared: { path: 'root/shared' },
      },
      upstreams: {
        b: { repo: 'https://github.com/org/b', submodule: 'upstream/b' },
        shared: {
          repo: 'https://github.com/org/root-shared',
          submodule: 'upstream/root-shared',
        },
        unlisted: {
          repo: 'https://github.com/org/unlisted',
          submodule: 'upstream/unlisted',
        },
      },
    }),
  )

  const tree = loadManifestTree(rootPath, dir)
  assert.deepEqual(
    tree.areas.map(entry => entry.area),
    ['root', 'acorn', 'explicit-area'],
  )
  assert.equal(Object.getPrototypeOf(tree.merged.upstreams), null)
  assert.equal(Object.getPrototypeOf(tree.merged.sites), null)
  assert.equal(
    tree.merged.upstreams?.['shared']?.repo,
    'https://github.com/org/root-shared',
  )
  assert.equal(tree.merged.sites?.['shared']?.path, 'root/shared')
  assert.equal(tree.merged.sites?.['ts']?.path, 'packages/ts')

  assert.equal(getPinnedSha(tree.merged.rows, 'pin-derived'), SHA_A)
  assert.equal(getPinnedSha(tree.merged.rows, 'pin-legacy'), SHA_C)
  assert.equal(
    getPinnedSha(tree.merged.rows, 'pin-dangling-upstream'),
    undefined,
  )
  assert.equal(
    getPinnedSha(tree.merged.rows, 'pin-missing-gitmodules'),
    undefined,
  )
  assert.equal(
    getPinnedSha(tree.areas[1]?.manifest.rows ?? [], 'pin-derived'),
    SHA_A,
  )
})

test('loadManifestTree skips .gitmodules derivation without repoRoot and honors explicit root area', t => {
  const dir = makeTempDir(t)
  const explicitRootPath = path.join(dir, 'explicit-root.json')
  writeFileSync(
    explicitRootPath,
    JSON.stringify({
      area: 'my-root',
      rows: [
        {
          id: 'pin-no-repo-root',
          kind: 'version-pin',
          upgrade_policy: 'locked',
          upstream: 'a',
        },
      ],
      upstreams: {
        a: { repo: 'https://github.com/org/a', submodule: 'upstream/a' },
      },
    }),
  )
  const noRepoRootTree = loadManifestTree(explicitRootPath)
  assert.equal(noRepoRootTree.areas[0]?.area, 'my-root')
  assert.equal(
    getPinnedSha(noRepoRootTree.merged.rows, 'pin-no-repo-root'),
    undefined,
  )
})
