import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { NpmWorkspaceLayout } from '../../../../../.vowen/scripts/registry/npm/workspace.mts'

interface SubjectMockState {
  layoutOverride: NpmWorkspaceLayout | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.bumpSubjectMocks')
const mockState: SubjectMockState = {
  layoutOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const WORKSPACE_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/npm/workspace.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:bump-subject-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(WORKSPACE_URL)}
          const state = globalThis[Symbol.for('vowen.test.bumpSubjectMocks')]
          export function resolveNpmWorkspaceLayout(rootPath) {
            if (state.layoutOverride) {
              return state.layoutOverride
            }
            return real.resolveNpmWorkspaceLayout(rootPath)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/release/bump/subject.mts') &&
      specifier === '../../registry/npm/workspace.mts'
    ) {
      return { shortCircuit: true, url: 'mock:bump-subject-workspace' }
    }
    return nextResolve(specifier, context)
  },
})

const { packageRepositoryUrl, resolveBumpSubject } =
  await import('../../../../../.vowen/scripts/release/bump/subject.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('resolveBumpSubject resolves a plain single-package repo', t => {
  mockState.layoutOverride = undefined
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bump-subject-single-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const pkgJson = {
    name: 'plain-pkg',
    repository: 'https://github.com/org/plain-pkg',
    version: '1.2.3',
  }
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkgJson))

  const result = resolveBumpSubject(dir)
  assert.equal(result.kind, 'subject')
  assert.equal(result.manifestPath, 'package.json')
  assert.equal(result.manifestVersion, '1.2.3')
  assert.equal(result.changelogPath, path.join(dir, 'CHANGELOG.md'))
  assert.equal(result.pkg.name, 'plain-pkg')
  assert.equal(
    packageRepositoryUrl(result.pkg),
    'https://github.com/org/plain-pkg',
  )
})

test('resolveBumpSubject backfills repository on redirected single-package subject', t => {
  mockState.layoutOverride = undefined
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bump-subject-redirect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'root-wrapper',
      private: true,
      publishConfig: { directory: 'packages/sub' },
      repository: { url: 'git+https://github.com/org/repo.git' },
    }),
  )
  const subDir = path.join(dir, 'packages', 'sub')
  mkdirSync(subDir, { recursive: true })
  writeFileSync(
    path.join(subDir, 'package.json'),
    JSON.stringify({
      name: '@org/sub',
      version: '0.4.0',
    }),
  )

  const result = resolveBumpSubject(dir)
  assert.equal(result.kind, 'subject')
  assert.equal(result.manifestPath, 'packages/sub/package.json')
  assert.equal(result.manifestVersion, '0.4.0')
  assert.equal(result.changelogPath, path.join(subDir, 'CHANGELOG.md'))
  assert.equal(
    packageRepositoryUrl(result.pkg),
    'git+https://github.com/org/repo.git',
  )
})

test('resolveBumpSubject resolves a multi-package workspace layout', t => {
  mockState.layoutOverride = undefined
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bump-subject-multi-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'workspace-root',
      private: true,
      repository: { url: 'https://github.com/org/multi' },
    }),
  )
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    'packages:\n  - packages/*\n',
  )
  const pkgDir = path.join(dir, 'packages', 'core')
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({
      name: '@org/core',
      version: '2.5.0',
    }),
  )

  const result = resolveBumpSubject(dir)
  assert.equal(result.kind, 'subject')
  assert.equal(result.layout.kind, 'multi')
  assert.equal(result.manifestPath, 'packages/core/package.json')
  assert.equal(result.manifestVersion, '2.5.0')
  assert.equal(result.changelogPath, path.join(dir, 'CHANGELOG.md'))
  assert.equal(packageRepositoryUrl(result.pkg), 'https://github.com/org/multi')
})

test('resolveBumpSubject refuses when resolved subject carries no version', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bump-subject-noversion-'))
  t.after(() => {
    mockState.layoutOverride = undefined
    rmSync(dir, { recursive: true, force: true })
  })

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'versionless', private: true }),
  )
  mockState.layoutOverride = {
    kind: 'multi',
    main: undefined,
    packages: [],
    repository: undefined,
    rootPath: dir,
    subject: undefined,
    versionSource: {
      name: 'versionless',
      relManifestPath: 'package.json',
      version: '',
    },
  }

  const result = resolveBumpSubject(dir)
  assert.deepEqual(result, {
    kind: 'refuse',
    message: 'package.json has no version field.',
  })
})

test('packageRepositoryUrl extracts string, object url, or undefined', () => {
  assert.equal(
    packageRepositoryUrl({ repository: 'https://github.com/a/b' }),
    'https://github.com/a/b',
  )
  assert.equal(
    packageRepositoryUrl({ repository: { url: 'https://github.com/a/c' } }),
    'https://github.com/a/c',
  )
  assert.equal(packageRepositoryUrl({ repository: {} }), undefined)
  assert.equal(packageRepositoryUrl({}), undefined)
})
