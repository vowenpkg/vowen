import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type {
  FOUNDATION_PACKAGES as FoundationPackagesDecl,
  bootstrapZeroDepPackages as BootstrapZeroDepPackagesDecl,
  isDeclaredDependency as IsDeclaredDependencyDecl,
  validateZeroDepManifest as ValidateZeroDepManifestDecl,
} from '../../../../../.vowen/scripts/setup/bootstrap/zero-dep-packages.d.mts'
import {
  FOUNDATION_PACKAGES,
  bootstrapZeroDepPackages,
  isDeclaredDependency,
  validateZeroDepManifest,
} from '../../../../../.vowen/scripts/setup/bootstrap/zero-dep-packages.mts'

const declPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/bootstrap/zero-dep-packages.d.mts',
    import.meta.url,
  ),
)

describe('zero-dep-packages.d.mts', () => {
  it('declares every runtime export matching zero-dep-packages.mjs', () => {
    const content = readFileSync(declPath, 'utf8')
    const expectedDeclarations = [
      'export declare const FOUNDATION_PACKAGES: readonly string[]',
      'export declare function isDeclaredDependency(',
      'export declare function validateZeroDepManifest(',
      'export declare function bootstrapZeroDepPackages(repoRoot: string): boolean',
    ]
    for (const signature of expectedDeclarations) {
      assert.ok(
        content.includes(signature),
        `missing declaration: ${signature}`,
      )
    }

    const typedPackages: typeof FoundationPackagesDecl = FOUNDATION_PACKAGES
    const typedIsDeclared: typeof IsDeclaredDependencyDecl =
      isDeclaredDependency
    const typedValidate: typeof ValidateZeroDepManifestDecl =
      validateZeroDepManifest
    const typedBootstrap: typeof BootstrapZeroDepPackagesDecl =
      bootstrapZeroDepPackages

    assert.ok(typedPackages.includes('@sinclair/typebox'))
    assert.equal(
      typedIsDeclared(
        { dependencies: { '@sinclair/typebox': '0.34.0' } },
        '@sinclair/typebox',
      ),
      true,
    )
    assert.equal(typedIsDeclared({}, '@sinclair/typebox'), false)

    assert.equal(
      typedValidate(
        { name: '@sinclair/typebox', version: '0.34.0' },
        '@sinclair/typebox',
        '0.34.0',
      ),
      undefined,
    )
    assert.match(
      typedValidate(
        { name: 'other', version: '0.34.0' },
        '@sinclair/typebox',
        '0.34.0',
      ) ?? '',
      /tarball package name is other/u,
    )
    assert.match(
      typedValidate(
        {
          name: '@sinclair/typebox',
          version: '0.34.0',
          dependencies: { lodash: '4.17.21' },
        },
        '@sinclair/typebox',
        '0.34.0',
      ) ?? '',
      /is no longer zero-dependency/u,
    )
    assert.equal(typeof typedBootstrap, 'function')
  })

  it('typed bootstrapZeroDepPackages handles isolated temp repos without mutating the repository', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-zero-dep-decl-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const typedBootstrap: typeof BootstrapZeroDepPackagesDecl =
      bootstrapZeroDepPackages

    const missingRepo = path.join(dir, 'missing')
    mkdirSync(missingRepo, { recursive: true })
    assert.equal(typedBootstrap(missingRepo), false)

    const emptyDepsRepo = path.join(dir, 'empty-deps')
    mkdirSync(emptyDepsRepo, { recursive: true })
    writeFileSync(
      path.join(emptyDepsRepo, 'package.json'),
      JSON.stringify({ name: 'demo', version: '1.0.0' }),
      'utf8',
    )
    assert.equal(typedBootstrap(emptyDepsRepo), true)

    const customBootstrapRepo = path.join(dir, 'custom-bootstrap')
    mkdirSync(path.join(customBootstrapRepo, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(customBootstrapRepo, 'scripts', 'bootstrap-from-registry.mts'),
      'export {}\n',
      'utf8',
    )
    assert.equal(typedBootstrap(customBootstrapRepo), true)
  })
})
