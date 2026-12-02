import { expect, it } from 'vitest'
import { jsParseYarnLock } from '../../../packages/pasta/src/eco/npm/yarn/lockfile/parse.mts'
import { jsParsePnpmLock } from '../../../packages/pasta/src/eco/npm/pnpm/lockfile/parse.mts'

it('consumes final metadata and dependency lines without final newlines', () => {
  const metadata = jsParseYarnLock(
    'alpha@^1:\n  version "1.0.0"\n  dependenciesMeta:\n    child:\n      optional: true',
  )
  expect(
    metadata.packages.map(({ name, version, isOptional, dependencies }) => ({
      name,
      version,
      isOptional,
      dependencies,
    })),
  ).toEqual([
    { name: 'alpha', version: '1.0.0', isOptional: false, dependencies: [] },
  ])
  const dependencies = jsParseYarnLock(
    'alpha@^1:\n  version "1.0.0"\n  dependencies:\n    beta:^2\n    gamma: ^3\n    ignored',
  )
  expect(dependencies.packages[0].dependencies).toEqual(['beta', 'gamma'])
})

it('indexes three versions and skips incomplete yarn entries without leaking metadata', () => {
  const parsed = jsParseYarnLock(
    [
      'alpha@^1:',
      '  version "1.0.0"',
      'alpha@^2:',
      '  version "2.0.0"',
      'alpha@^3:',
      '  version "3.0.0"',
      'missing@^1:',
      '  resolved "https://example.test/no-version.tgz"',
    ].join('\n'),
  )
  expect(parsed._index.alpha).toEqual([0, 1, 2])
  expect(parsed.packages.map(({ name, version }) => [name, version])).toEqual([
    ['alpha', '1.0.0'],
    ['alpha', '2.0.0'],
    ['alpha', '3.0.0'],
  ])
  expect(parsed._index.missing).toBeUndefined()
})

it('keeps first importer identities, classifies dev dependencies and ignores unknown lines', () => {
  const parsed = jsParsePnpmLock(
    [
      'lockfileVersion: 9',
      'importers:',
      '  .:',
      '    dependencies:',
      '      alpha: 1.0.0',
      '      unknown-line',
      '    devDependencies:',
      '      beta: 2.0.0',
      '      resolution: {}',
      '',
      '  packages/other:',
      '    dependencies:',
      '      alpha: 9.0.0',
      '    optionalDependencies:',
      '      gamma: 3.0.0',
    ].join('\n'),
  )
  expect(
    parsed.packages.map(({ name, version, depType, isDev, isOptional }) => ({
      name,
      version,
      depType,
      isDev,
      isOptional,
    })),
  ).toEqual([
    {
      name: 'alpha',
      version: '1.0.0',
      depType: 'prod',
      isDev: false,
      isOptional: false,
    },
    {
      name: 'beta',
      version: '2.0.0',
      depType: 'dev',
      isDev: true,
      isOptional: false,
    },
    {
      name: 'gamma',
      version: '3.0.0',
      depType: 'optional',
      isDev: false,
      isOptional: true,
    },
  ])
})

it('preserves false snapshot flags and ignores malformed dependency entries', () => {
  const parsed = jsParsePnpmLock(
    [
      'lockfileVersion: 9',
      'packages:',
      '  alpha@1.0.0:',
      '    dev: false',
      '    optional: false',
      '    dependencies:',
      '      beta: 2.0.0',
      '      ignored',
      '    arbitrary: value',
    ].join('\n'),
  )
  expect(parsed.packages).toHaveLength(1)
  expect(parsed.packages[0]).toMatchObject({
    name: 'alpha',
    version: '1.0.0',
    isDev: false,
    isOptional: false,
    dependencies: ['beta'],
  })
  expect(parsed.packages[0]).not.toHaveProperty('_inDeps')
})
