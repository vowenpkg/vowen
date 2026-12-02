import assert from 'node:assert/strict'
import test from 'node:test'

import {
  composeGitignore,
  parseGitignoreSections,
} from '../../../../.vowen/scripts/gitignore/compose.mts'

test('parseGitignoreSections defaults unmarked lines to repo when no markers or when vowen region exists', () => {
  const plain = parseGitignoreSections('\n  \nnode_modules/\n\ndist/\n  \n')
  assert.deepEqual(plain, {
    __proto__: null,
    vowen: [],
    vowenAllowlist: [],
    pack: [],
    repo: ['node_modules/', '', 'dist/'],
    denyByDefault: false,
  })

  const legacy = parseGitignoreSections(
    [
      '# <vowen-canonical>',
      '.vowen-cache/',
      '# </vowen-canonical>',
      'coverage/',
      '# <vowen-pack>',
      '.vowen/pack/*',
      '# </vowen-pack>',
      '# <vowen-allowlist>',
      '!.vowen/keep/',
      '# </vowen-allowlist>',
    ].join('\r\n'),
  )
  assert.deepEqual(legacy, {
    __proto__: null,
    vowen: ['.vowen-cache/'],
    vowenAllowlist: ['!.vowen/keep/'],
    pack: ['.vowen/pack/*'],
    repo: ['coverage/'],
    denyByDefault: false,
  })
})

test('parseGitignoreSections defaults unmarked lines to vowen for repo-cutout hybrids and supports unmarkedOwner override', () => {
  const hybrid = parseGitignoreSections(
    [
      '*',
      '!*/',
      '.tmp/',
      '# <repo-canonical>',
      'build/',
      '!*/',
      '# </repo-canonical>',
    ].join('\n'),
  )
  assert.deepEqual(hybrid, {
    __proto__: null,
    vowen: ['.tmp/'],
    vowenAllowlist: [],
    pack: [],
    repo: ['build/'],
    denyByDefault: true,
  })

  const overridden = parseGitignoreSections(
    ['# <repo>', 'build/', '# </repo>', 'custom/'].join('\n'),
    { unmarkedOwner: 'repo' },
  )
  assert.deepEqual(overridden, {
    __proto__: null,
    vowen: [],
    vowenAllowlist: [],
    pack: [],
    repo: ['build/', 'custom/'],
    denyByDefault: false,
  })
})

test('parseGitignoreSections allows nested vowen-allowlist and vowen-pack inside vowen', () => {
  const parsed = parseGitignoreSections(
    [
      '# <vowen>',
      '*',
      '!*/',
      '# <vowen-pack>',
      '/pkg/vowen/*',
      '# </vowen-pack>',
      '# <vowen-allowlist>',
      '!/pkg/',
      '# </vowen-allowlist>',
      '.vowen/tmp/',
      '# </vowen>',
    ].join('\n'),
  )
  assert.deepEqual(parsed, {
    __proto__: null,
    vowen: ['.vowen/tmp/'],
    vowenAllowlist: ['!/pkg/'],
    pack: ['/pkg/vowen/*'],
    repo: [],
    denyByDefault: true,
  })
})

test('parseGitignoreSections rejects unmatched, nested, and unclosed ownership markers', () => {
  assert.throws(
    () => parseGitignoreSections('# </repo>'),
    /unmatched ownership marker/,
  )
  assert.throws(
    () => parseGitignoreSections('# <vowen>\n# </repo>'),
    /unmatched ownership marker/,
  )
  assert.throws(
    () => parseGitignoreSections('# <repo>\n# <vowen>\n# </vowen>\n# </repo>'),
    /nested ownership region/,
  )
  assert.throws(
    () =>
      parseGitignoreSections(
        '# <repo>\n# <vowen-pack>\n# </vowen-pack>\n# </repo>',
      ),
    /nested ownership region/,
  )
  assert.throws(
    () =>
      parseGitignoreSections(
        '# <vowen-pack>\n# <vowen-allowlist>\n# </vowen-allowlist>\n# </vowen-pack>',
      ),
    /nested ownership region/,
  )
  assert.throws(
    () => parseGitignoreSections('# <vowen>\n.tmp/'),
    /unclosed ownership region/,
  )
})

test('composeGitignore preserves target sections when optional overrides are omitted', () => {
  const target = [
    '*',
    '!*/',
    '.vowen/logs/',
    '# <vowen-pack>',
    '/packages/a/vowen/*',
    '# </vowen-pack>',
    '# <repo>',
    'dist/',
    '# </repo>',
    '# <vowen-allowlist>',
    '!/packages/',
    '!/packages/a/',
    '!/packages/a/vowen/',
    '!/packages/a/vowen/README.md',
    '!/unrelated/',
    '!/packages/',
    '# </vowen-allowlist>',
    '',
  ].join('\n')

  const result = composeGitignore({ target })
  assert.equal(
    result,
    [
      '*',
      '!*/',
      '.vowen/logs/',
      '# <vowen-pack>',
      '/packages/a/vowen/*',
      '# </vowen-pack>',
      '# <repo>',
      'dist/',
      '# </repo>',
      '# <vowen-allowlist>',
      '!/packages/',
      '!/packages/a/',
      '!/packages/a/vowen/',
      '/packages/a/vowen/*',
      '!/packages/a/vowen/README.md',
      '!/unrelated/',
      '# </vowen-allowlist>',
      '',
    ].join('\n'),
  )
})

test('composeGitignore applies block overrides, pack directory closures, and denyByDefault precedence', () => {
  const fromEmptyTarget = composeGitignore({
    target: '   \n  ',
    vowenBlock: '*\n!*/\n.vowen/cache/\n',
    repoBlock: '\ncoverage/\n',
    packBlock: [
      '# <vowen-pack>',
      '# comment',
      '',
      '!not-a-root',
      'glob?.txt',
      'bracket[a].txt',
      '/sub/dir/vowen/extra/',
      'other/',
      '# </vowen-pack>',
    ].join('\n'),
    vowenAllowlist: [
      '# <vowen-allowlist>',
      '!/sub/dir/vowen/',
      '/sub/dir/vowen/*',
      '!/sub/dir/vowen/nested/',
      '!/other/',
      '# </vowen-allowlist>',
    ].join('\n'),
  })

  assert.equal(
    fromEmptyTarget,
    [
      '*',
      '!*/',
      '.vowen/cache/',
      '# <vowen-pack>',
      '# comment',
      '',
      '!not-a-root',
      'glob?.txt',
      'bracket[a].txt',
      '/sub/dir/vowen/extra/',
      'other/',
      '# </vowen-pack>',
      '# <repo>',
      'coverage/',
      '# </repo>',
      '# <vowen-allowlist>',
      '!/sub/dir/vowen/',
      '/sub/dir/vowen/*',
      '!/sub/dir/vowen/nested/',
      '/sub/dir/vowen/nested/*',
      '!/other/',
      '/other/*',
      '# </vowen-allowlist>',
      '',
    ].join('\n'),
  )

  const keepTargetDenyFalse = composeGitignore({
    target: '# <repo>\ndist/\n# </repo>\n',
    vowenBlock: '*\n.vowen/cache/\n',
  })
  assert.equal(
    keepTargetDenyFalse,
    ['.vowen/cache/', '# <repo>', 'dist/', '# </repo>', ''].join('\n'),
  )

  const explicitDenyOverride = composeGitignore({
    target: '*\n!*/\n# <repo>\ndist/\n# </repo>\n',
    vowenBlock: '.vowen/cache/',
    denyByDefault: false,
  })
  assert.equal(
    explicitDenyOverride,
    ['.vowen/cache/', '# <repo>', 'dist/', '# </repo>', ''].join('\n'),
  )

  const emptyTargetWithoutVowenDeny = composeGitignore({
    target: '',
  })
  assert.equal(
    emptyTargetWithoutVowenDeny,
    ['# <repo>', '# </repo>', ''].join('\n'),
  )
})
