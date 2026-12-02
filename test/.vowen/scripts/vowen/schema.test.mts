import assert from 'node:assert/strict'
import test from 'node:test'
import { Value } from '@sinclair/typebox/value'

import { VowenConfigSchema } from '../../../../.vowen/scripts/vowen/schema.mts'
import type {
  BuildConfig,
  Capabilities,
  Coverage,
  Repo,
  Secondary,
  Vite,
  Vitest,
  VowenConfig,
} from '../../../../.vowen/scripts/vowen/schema.mts'

test('VowenConfigSchema accepts a minimal valid config', () => {
  const repo: Repo = { type: 'solo' }
  const build: BuildConfig = { from: 'npm-registry', type: 'js' }
  const config: VowenConfig = {
    build,
    repo,
    repoName: 'vowen-lib',
    schemaVersion: 1,
  }

  assert.equal(Value.Check(VowenConfigSchema, config), true)
})

test('VowenConfigSchema accepts optional fields and typed sub-schemas', () => {
  const secondary: Secondary = { from: 'npm-registry', type: 'addon' }
  const capabilities: Capabilities = {
    cargo: ['.'],
  }
  const vite: Vite = {
    allowEsbuild: 'tests only',
  }
  const vitest: Vitest = {
    maxWorkers: 2,
    pool: 'threads',
  }
  const coverage: Coverage = {
    exclude: {
      add: ['dist/**'],
      remove: ['scripts/**'],
    },
    include: ['src/**/*.mts'],
  }

  const config: VowenConfig = {
    $schema: './vowen-schema.json',
    build: {
      bundlesVendoredDeps: true,
      coverageArtifacts: ['dist/index.mjs'],
      from: 'crates-registry',
      runtime: 'node',
      type: 'rust',
    },
    capabilities,
    coverage,
    pathsAllowlist: [
      {
        file: 'src/example.mts',
        line: 12,
        pattern: 'tmp',
        reason: 'intentional fixture path',
        rule: 'A',
        snippet_hash: '0123456789ab',
      },
    ],
    repo: { type: 'mono' },
    repoName: 'ultrathink-2',
    schemaVersion: 1,
    secondaries: [secondary],
    vite,
    vitest,
  }

  assert.equal(Value.Check(VowenConfigSchema, config), true)
})

test('VowenConfigSchema rejects invalid schemaVersion, repoName, repo, build, and allowlist entries', () => {
  const base = {
    build: { from: 'npm-registry', type: 'js' },
    repo: { type: 'solo' },
    repoName: 'vowen-lib',
    schemaVersion: 1,
  }

  assert.equal(
    Value.Check(VowenConfigSchema, { ...base, schemaVersion: 2 }),
    false,
  )
  assert.equal(
    Value.Check(VowenConfigSchema, { ...base, repoName: 'Invalid_Name' }),
    false,
  )
  assert.equal(
    Value.Check(VowenConfigSchema, { ...base, repoName: '-leading-dash' }),
    false,
  )
  assert.equal(
    Value.Check(VowenConfigSchema, { ...base, repo: { type: 'workspace' } }),
    false,
  )
  assert.equal(
    Value.Check(VowenConfigSchema, {
      ...base,
      build: { from: 'unknown-registry', type: 'js' },
    }),
    false,
  )
  assert.equal(
    Value.Check(VowenConfigSchema, {
      ...base,
      secondaries: [{ from: 'npm-registry', type: 'invalid' }],
    }),
    false,
  )
  assert.equal(
    Value.Check(VowenConfigSchema, {
      ...base,
      pathsAllowlist: [{ rule: 'A' }],
    }),
    false,
  )
  assert.equal(
    Value.Check(VowenConfigSchema, {
      build: base.build,
      repo: base.repo,
      repoName: base.repoName,
    }),
    false,
  )
})
