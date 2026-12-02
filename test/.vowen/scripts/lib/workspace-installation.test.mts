import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  assertWorkspaceDependenciesInstalled,
  findWorkspaceDependencyGaps,
} from '../../../../.vowen/scripts/lib/workspace-installation.mts'

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
}

test('findWorkspaceDependencyGaps reports missing or invalid root manifest', t => {
  const missingRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-ws-missing-'))
  t.after(() => rmSync(missingRoot, { force: true, recursive: true }))

  assert.deepEqual(findWorkspaceDependencyGaps(missingRoot), [
    {
      dependency: '',
      reason: 'missing or invalid root manifest',
      where: path.join(missingRoot, 'package.json'),
    },
  ])

  const arrayManifestRoot = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-ws-array-'),
  )
  t.after(() => rmSync(arrayManifestRoot, { force: true, recursive: true }))
  writeJson(path.join(arrayManifestRoot, 'package.json'), [
    'not',
    'an',
    'object',
  ])

  assert.deepEqual(findWorkspaceDependencyGaps(arrayManifestRoot), [
    {
      dependency: '',
      reason: 'missing or invalid root manifest',
      where: path.join(arrayManifestRoot, 'package.json'),
    },
  ])

  const brokenJsonRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-ws-json-'))
  t.after(() => rmSync(brokenJsonRoot, { force: true, recursive: true }))
  writeFileSync(path.join(brokenJsonRoot, 'package.json'), '{bad', 'utf8')

  assert.deepEqual(findWorkspaceDependencyGaps(brokenJsonRoot), [
    {
      dependency: '',
      reason: 'missing or invalid root manifest',
      where: path.join(brokenJsonRoot, 'package.json'),
    },
  ])
})

test('findWorkspaceDependencyGaps detects foreign node_modules symlink and allows internal symlink', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-ws-symlink-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))

  const foreignTarget = path.join(base, 'other-repo', 'node_modules')
  mkdirSync(foreignTarget, { recursive: true })

  const foreignRepo = path.join(base, 'foreign-repo')
  mkdirSync(foreignRepo, { recursive: true })
  writeJson(path.join(foreignRepo, 'package.json'), { name: 'foreign-repo' })
  symlinkSync(foreignTarget, path.join(foreignRepo, 'node_modules'))

  assert.deepEqual(findWorkspaceDependencyGaps(foreignRepo), [
    {
      dependency: '',
      reason: 'foreign root node_modules symlink',
      where: path.join(foreignRepo, 'node_modules'),
    },
  ])

  assert.throws(
    () => assertWorkspaceDependenciesInstalled(foreignRepo),
    error => {
      assert.ok(error instanceof Error)
      assert.equal(
        (error as Error & { code?: string }).code,
        'ERR_WORKSPACE_DEPENDENCY_GAPS',
      )
      assert.match(
        error.message,
        /\(workspace\) — foreign root node_modules symlink/,
      )
      assert.match(
        error.message,
        /unlink only the foreign node_modules symlink/,
      )
      return true
    },
  )

  const internalRepo = path.join(base, 'internal-repo')
  const internalStore = path.join(internalRepo, '.store', 'node_modules')
  mkdirSync(internalStore, { recursive: true })
  writeJson(path.join(internalRepo, 'package.json'), {
    dependencies: { ok: '1.0.0' },
    name: 'internal-repo',
  })
  writeJson(path.join(internalStore, 'ok', 'package.json'), { name: 'ok' })
  symlinkSync(internalStore, path.join(internalRepo, 'node_modules'))

  assert.deepEqual(findWorkspaceDependencyGaps(internalRepo), [])
  assert.doesNotThrow(() => assertWorkspaceDependenciesInstalled(internalRepo))
})

test('findWorkspaceDependencyGaps validates dependencies, optional skips, and invalid manifests/names', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ws-deps-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  writeJson(path.join(root, 'package.json'), {
    dependencies: {
      '../escape': '1.0.0',
      '@scope/good': '1.0.0',
      'broken-dep': '1.0.0',
      'missing-dep': '1.0.0',
      'opt-dep': '1.0.0',
    },
    devDependencies: ['not-a-map'],
    name: 'root',
    optionalDependencies: {
      'opt-dep': '1.0.0',
    },
  })

  writeJson(path.join(root, 'node_modules', '@scope/good', 'package.json'), {
    name: '@scope/good',
  })
  mkdirSync(path.join(root, 'node_modules', 'broken-dep'), { recursive: true })
  writeFileSync(
    path.join(root, 'node_modules', 'broken-dep', 'package.json'),
    'null',
    'utf8',
  )

  const manifest = path.join(root, 'package.json')
  assert.deepEqual(findWorkspaceDependencyGaps(root), [
    {
      dependency: '../escape',
      reason: 'invalid dependency name',
      where: manifest,
    },
    {
      dependency: 'broken-dep',
      reason: 'invalid installed package metadata',
      where: manifest,
    },
    {
      dependency: 'missing-dep',
      reason: 'missing dependency link or target metadata',
      where: manifest,
    },
  ])

  assert.throws(
    () => assertWorkspaceDependenciesInstalled(root),
    error => {
      assert.ok(error instanceof Error)
      assert.equal(
        (error as Error & { code?: string }).code,
        'ERR_WORKSPACE_DEPENDENCY_GAPS',
      )
      assert.match(
        error.message,
        /Fix: run pnpm install --frozen-lockfile in this checkout\./,
      )
      return true
    },
  )
})

test('findWorkspaceDependencyGaps respects os and cpu constraints', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ws-platform-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))

  writeJson(path.join(root, 'package.json'), {
    name: 'root',
  })
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    ['packages:', "  - 'packages/*'"].join('\n'),
    'utf8',
  )

  writeJson(path.join(root, 'packages', 'excluded-os', 'package.json'), {
    dependencies: { absent: '1.0.0' },
    name: 'excluded-os',
    os: ['!linux', 123],
  })
  writeJson(path.join(root, 'packages', 'other-cpu', 'package.json'), {
    cpu: ['arm64'],
    dependencies: { absent: '1.0.0' },
    name: 'other-cpu',
  })
  writeJson(path.join(root, 'packages', 'negation-only', 'package.json'), {
    cpu: ['!ia32'],
    dependencies: { absent: '1.0.0' },
    name: 'negation-only',
    os: ['any'],
  })

  assert.deepEqual(
    findWorkspaceDependencyGaps(root, { arch: 'x64', platform: 'linux' }),
    [
      {
        dependency: 'absent',
        reason: 'missing dependency link or target metadata',
        where: path.join(root, 'packages', 'negation-only', 'package.json'),
      },
    ],
  )
})

test('findWorkspaceDependencyGaps discovers workspaces and handles isolated vs hoisted linkers', t => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'vowen-ws-linker-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))

  const root = path.join(base, 'repo')
  mkdirSync(root, { recursive: true })
  writeJson(path.join(root, 'package.json'), {
    dependencies: { shared: '1.0.0' },
    name: 'root',
  })
  writeJson(path.join(root, 'node_modules', 'shared', 'package.json'), {
    name: 'shared',
  })
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    [
      'packages:',
      "  - 'packages/*'",
      "  - '!packages/ignored'",
      "  - '../sibling'",
    ].join('\n'),
    'utf8',
  )

  // Directory without package.json is ignored.
  mkdirSync(path.join(root, 'packages', 'no-manifest'), { recursive: true })
  // Excluded workspace is ignored.
  writeJson(path.join(root, 'packages', 'ignored', 'package.json'), {
    dependencies: { missing: '1.0.0' },
    name: 'ignored',
  })
  // Sub-workspace with malformed JSON produces invalid workspace manifest.
  mkdirSync(path.join(root, 'packages', 'bad-manifest'), { recursive: true })
  writeFileSync(
    path.join(root, 'packages', 'bad-manifest', 'package.json'),
    '{not-json',
    'utf8',
  )
  // Sub-workspace relying on hoisted root dependency.
  writeJson(path.join(root, 'packages', 'app', 'package.json'), {
    dependencies: { shared: '1.0.0' },
    name: 'app',
  })
  // External sibling workspace matched via ../sibling to exercise root walk termination.
  writeJson(path.join(base, 'sibling', 'package.json'), {
    dependencies: { 'never-installed': '1.0.0' },
    name: 'sibling',
  })

  // Isolated linker (YAML): app does not see root's shared dependency.
  writeFileSync(
    path.join(root, 'node_modules', '.modules.yaml'),
    'nodeLinker: isolated\n',
    'utf8',
  )
  const sortByWhere = <T extends { where: string }>(items: readonly T[]): T[] =>
    [...items].toSorted((a, b) => a.where.localeCompare(b.where))

  const isolatedGaps = sortByWhere(findWorkspaceDependencyGaps(root))
  assert.deepEqual(
    isolatedGaps,
    sortByWhere([
      {
        dependency: '',
        reason: 'invalid workspace manifest',
        where: path.join(root, 'packages', 'bad-manifest', 'package.json'),
      },
      {
        dependency: 'shared',
        reason: 'missing dependency link or target metadata',
        where: path.join(root, 'packages', 'app', 'package.json'),
      },
      {
        dependency: 'never-installed',
        reason: 'missing dependency link or target metadata',
        where: path.join(base, 'sibling', 'package.json'),
      },
    ]),
  )

  // Hoisted linker (YAML with quotes and comment): app resolves shared from root.
  writeFileSync(
    path.join(root, 'node_modules', '.modules.yaml'),
    "nodeLinker: 'hoisted' # enabled\n",
    'utf8',
  )
  const hoistedYamlGaps = sortByWhere(findWorkspaceDependencyGaps(root))
  assert.deepEqual(
    hoistedYamlGaps,
    sortByWhere([
      {
        dependency: '',
        reason: 'invalid workspace manifest',
        where: path.join(root, 'packages', 'bad-manifest', 'package.json'),
      },
      {
        dependency: 'never-installed',
        reason: 'missing dependency link or target metadata',
        where: path.join(base, 'sibling', 'package.json'),
      },
    ]),
  )

  // Hoisted linker (JSON format): also resolves shared from root.
  writeFileSync(
    path.join(root, 'node_modules', '.modules.yaml'),
    '{"nodeLinker":"hoisted"}\n',
    'utf8',
  )
  const hoistedJsonGaps = sortByWhere(findWorkspaceDependencyGaps(root))
  assert.deepEqual(hoistedJsonGaps, hoistedYamlGaps)
})
