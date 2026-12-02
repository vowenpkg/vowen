import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyPinShadowFixes,
  diagnosePinShadowGaps,
} from '../../../../../.vowen/scripts/doctor/pin-shadow/gap.mts'

test('diagnosePinShadowGaps detects direct pins across shadowable sections and deduplicates fixes', () => {
  const workspaceYaml = [
    'catalog:',
    '  oxfmt: ^0.57.0',
    '  zod: ^3.24.0',
    '  ignored-dep: ^1.0.0',
    '  tslib: ^2.6.0',
    '',
    'catalogShadowIgnore:',
    '  - ignored-dep',
  ].join('\n')

  const result = diagnosePinShadowGaps({
    packageJsons: [
      {
        content: '{ invalid json',
        path: 'packages/broken/package.json',
      },
      {
        content: JSON.stringify({
          dependencies: {
            'catalog-ref': 'catalog:',
            'file-ref': 'file:../local',
            'git-ref': 'git+https://example.com/repo.git',
            'http-ref': 'http://example.com/pkg.tgz',
            'https-ref': 'https://example.com/pkg.tgz',
            'ignored-dep': '1.0.0',
            'link-ref': 'link:../linked',
            'non-string': 42,
            'npm-ref': 'npm:other@1.0.0',
            'unlisted-dep': '1.2.3',
            'ws-ref': 'workspace:*',
            oxfmt: '0.48.0',
          },
          devDependencies: {
            oxfmt: '0.48.0',
            zod: 'catalog:',
          },
          optionalDependencies: {
            tslib: '2.5.0',
          },
          peerDependencies: {
            zod: '^3.0.0',
          },
        }),
        path: 'packages/app/package.json',
      },
      {
        content: JSON.stringify({
          dependencies: 'not-an-object',
          devDependencies: {
            zod: '^3.20.0',
          },
        }),
        path: 'packages/lib/package.json',
      },
    ],
    workspaceYaml,
  })

  assert.equal(result.findings.length, 4)
  assert.equal(result.findings[0]!.fixable, true)
  assert.equal(result.findings[0]!.where, 'packages/app/package.json')
  assert.equal(
    result.findings[0]!.what,
    "Direct pin shadows catalog entry: 'oxfmt'",
  )
  assert.equal(
    result.findings[0]!.saw,
    'dependencies.oxfmt pinned at "0.48.0" while the catalog carries ^0.57.0',
  )
  assert.match(result.findings[0]!.wanted, /"oxfmt": "catalog:"/)
  assert.match(result.findings[0]!.fix, /catalogShadowIgnore/)

  assert.equal(
    result.findings[1]!.saw,
    'devDependencies.oxfmt pinned at "0.48.0" while the catalog carries ^0.57.0',
  )
  assert.equal(
    result.findings[2]!.saw,
    'optionalDependencies.tslib pinned at "2.5.0" while the catalog carries ^2.6.0',
  )
  assert.equal(result.findings[3]!.where, 'packages/lib/package.json')

  assert.deepEqual(result.fixes, [
    { deps: ['oxfmt', 'tslib'], path: 'packages/app/package.json' },
    { deps: ['zod'], path: 'packages/lib/package.json' },
  ])
})

test('diagnosePinShadowGaps returns empty when no shadowable pins exist', () => {
  const result = diagnosePinShadowGaps({
    packageJsons: [
      {
        content: JSON.stringify({
          dependencies: {
            oxfmt: 'workspace:*',
            zod: 'catalog:',
          },
        }),
        path: 'package.json',
      },
    ],
    workspaceYaml: 'catalog:\n  oxfmt: ^0.57.0\n  zod: ^3.24.0\n',
  })

  assert.deepEqual(result, { findings: [], fixes: [] })
})

test('applyPinShadowFixes rewrites only direct registry pins in shadowable sections', () => {
  const input = JSON.stringify(
    {
      dependencies: {
        oxfmt: '0.48.0',
        zod: 'workspace:*',
      },
      devDependencies: null,
      name: 'pkg-a',
      optionalDependencies: {
        tslib: '2.5.0',
      },
      overrides: {
        oxfmt: '0.48.0',
      },
      peerDependencies: {
        oxfmt: '^0.48.0',
      },
      scripts: {
        fmt: 'oxfmt 0.48.0',
      },
    },
    undefined,
    2,
  )

  const updated = applyPinShadowFixes({
    content: input,
    deps: ['oxfmt', 'zod', 'tslib'],
  })

  assert.ok(updated.endsWith('\n'))
  assert.deepEqual(JSON.parse(updated), {
    dependencies: {
      oxfmt: 'catalog:',
      zod: 'workspace:*',
    },
    devDependencies: null,
    name: 'pkg-a',
    optionalDependencies: {
      tslib: 'catalog:',
    },
    overrides: {
      oxfmt: '0.48.0',
    },
    peerDependencies: {
      oxfmt: '^0.48.0',
    },
    scripts: {
      fmt: 'oxfmt 0.48.0',
    },
  })
})
