import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isCoveredByFiles } from '../../../../.vowen/scripts/pack/files.mts'
import {
  findBogusPackEntries,
  findMissingEssentialRootFiles,
  hasRequiredFilesField,
  isAlwaysIncludedRootFile,
} from '../../../../.vowen/scripts/pack/packlist-rules.mts'

describe('packlist-rules', () => {
  it('matches npm-packlist@v11.3.2 & pnpm@v12.28.0 always-included root files', () => {
    assert.equal(isAlwaysIncludedRootFile('package.json'), true)
    assert.equal(isAlwaysIncludedRootFile('README'), true)
    assert.equal(isAlwaysIncludedRootFile('README.md'), true)
    assert.equal(isAlwaysIncludedRootFile('LICENSE'), true)
    assert.equal(isAlwaysIncludedRootFile('LICENCE.txt'), true)
    assert.equal(isAlwaysIncludedRootFile('COPYING'), true)

    assert.equal(isAlwaysIncludedRootFile('CHANGELOG.md'), false)
    assert.equal(isAlwaysIncludedRootFile('README.md~'), false)
    assert.equal(isAlwaysIncludedRootFile('LICENSE$'), false)
    assert.equal(isAlwaysIncludedRootFile('sub/README.md'), false)
  })

  it('requires a non-empty positive files array on non-private manifests', () => {
    assert.equal(hasRequiredFilesField({ private: true }), true)
    assert.equal(hasRequiredFilesField({ files: ['dist'] }), true)
    assert.equal(hasRequiredFilesField({}), false)
    assert.equal(hasRequiredFilesField({ files: [] }), false)
    assert.equal(hasRequiredFilesField({ files: ['!test/**'] }), false)
  })

  it('supports leading-dot entries and negation globs in isCoveredByFiles', () => {
    assert.equal(
      isCoveredByFiles('.claude-plugin/plugin.json', ['.claude-plugin']),
      true,
    )
    assert.equal(isCoveredByFiles('.mcp.json', ['.mcp.json']), true)
    assert.equal(isCoveredByFiles('.cargo/config.toml', ['.cargo']), true)

    const aiFiles = ['catalog', '!catalog/hooks/**/test/**']
    assert.equal(
      isCoveredByFiles('catalog/hooks/vowen/foo/index.mts', aiFiles),
      true,
    )
    assert.equal(
      isCoveredByFiles('catalog/hooks/vowen/foo/test/index.test.mts', aiFiles),
      false,
    )
  })

  it('detects bogus tarball entries while allowing legitimate assets', () => {
    const findings = findBogusPackEntries(
      [
        'package/package.json',
        'package/README.md',
        'package/LICENSE',
        'package/dist/index.cjs',
        'package/dist/scripts/cli.cjs',
        'package/.claude/settings.json',
        'package/.env.local',
        'package/.DS_Store',
        'package/pnpm-lock.yaml',
        'package/test/foo.test.mts',
        'package/.secret',
        'package/extra.txt',
      ],
      ['dist'],
      { main: './dist/index.cjs' },
    )
    assert.deepEqual(
      findings.map(f => [f.path, f.category]),
      [
        ['.claude/settings.json', 'scaffolding'],
        ['.env.local', 'default_ignored'],
        ['.DS_Store', 'default_ignored'],
        ['pnpm-lock.yaml', 'default_ignored'],
        ['test/foo.test.mts', 'dev_or_test'],
        ['.secret', 'hidden'],
        ['extra.txt', 'outside_files'],
      ],
    )
  })

  it('allows explicitly allowlisted dotdirs, hooks/, and skill assets', () => {
    const pluginFindings = findBogusPackEntries(
      [
        'package/package.json',
        'package/README.md',
        'package/LICENSE',
        'package/.claude-plugin/plugin.json',
        'package/.mcp.json',
        'package/hooks/hooks.json',
      ],
      ['.claude-plugin', 'hooks', '.mcp.json', 'README.md'],
    )
    assert.deepEqual(pluginFindings, [])

    const skillFindings = findBogusPackEntries(
      [
        'package/package.json',
        'package/README.md',
        'package/LICENSE',
        'package/catalog/skills/vowen/demo/scripts/setup.mts',
        'package/catalog/skills/vowen/demo/references/example.test.mts',
      ],
      ['catalog'],
    )
    assert.deepEqual(skillFindings, [])

    const shipCatalogFindings = findBogusPackEntries(
      [
        'package/package.json',
        'package/README.md',
        'package/LICENSE',
        'package/dist/packages/ship/scripts/publish-brew.mts',
        'package/dist/packages/ship/scripts/bot/gate.mts',
        'package/dist/packages/ship/scripts/bot/aiah-bot.schema.json',
        'package/dist/packages/ship/scripts/publish-brew.test.mts',
        'package/packages/ship/scripts/publish-brew.mts',
        'package/dist/packages/pasta/rolldown/tests/build-report.test.mts',
        'package/dist/packages/pasta/rolldown/tests/build-fixture.mts',
      ],
      ['dist', 'packages'],
    )
    assert.deepEqual(
      shipCatalogFindings.map(f => [f.path, f.category]),
      [
        ['dist/packages/ship/scripts/publish-brew.test.mts', 'dev_or_test'],
        ['packages/ship/scripts/publish-brew.mts', 'dev_or_test'],
      ],
    )

    const shipPkgFindings = findBogusPackEntries(
      [
        'package/package.json',
        'package/README.md',
        'package/LICENSE',
        'package/scripts/publish-brew.mts',
        'package/scripts/bot/gate.mts',
        'package/scripts/publish-brew.test.mts',
      ],
      ['scripts'],
      { name: '@vowen/ship' },
    )
    assert.deepEqual(
      shipPkgFindings.map(f => [f.path, f.category]),
      [['scripts/publish-brew.test.mts', 'dev_or_test']],
    )

    const pastaPkgFindings = findBogusPackEntries(
      [
        'package/package.json',
        'package/README.md',
        'package/LICENSE',
        'package/rolldown/tests/build-report.test.mts',
        'package/rolldown/tests/build-fixture.mts',
        'package/src/foo.test.mts',
      ],
      ['rolldown', 'src'],
      { name: '@vowen/pasta' },
    )
    assert.deepEqual(
      pastaPkgFindings.map(f => [f.path, f.category]),
      [['src/foo.test.mts', 'dev_or_test']],
    )
  })

  it('detects missing essential root README and LICENSE', () => {
    assert.deepEqual(
      findMissingEssentialRootFiles(['package.json', 'dist/index.cjs']),
      ['README', 'LICENSE'],
    )
    assert.deepEqual(
      findMissingEssentialRootFiles(['package.json', 'README.md', 'COPYING']),
      [],
    )
  })
})
