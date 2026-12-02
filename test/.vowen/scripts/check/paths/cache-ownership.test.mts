import assert from 'node:assert/strict'
import test from 'node:test'

import {
  findUnownedCachePaths,
  scanCacheOwnershipLines,
} from '../../../../../.vowen/scripts/check/paths/cache-ownership.mts'
import {
  clearFindings,
  getFindings,
} from '../../../../../.vowen/scripts/check/paths/state.mts'

test('findUnownedCachePaths detects unowned repo-local caches and skips valid/external ones', () => {
  assert.deepEqual(findUnownedCachePaths('.cache/custom/file'), [
    { child: 'custom', path: '.cache/custom' },
  ])
  assert.deepEqual(
    findUnownedCachePaths('foo/.cache/custom/sub .cache/other'),
    [
      { child: 'custom', path: 'foo/.cache/custom' },
      { child: 'other', path: '.cache/other' },
    ],
  )
  assert.deepEqual(findUnownedCachePaths('dir\\.cache\\win-tool\\out'), [
    { child: 'win-tool', path: 'dir\\.cache\\win-tool' },
  ])
  assert.deepEqual(findUnownedCachePaths('CACHE_DIR=".cache//nested"'), [
    { child: 'nested', path: '.cache//nested' },
  ])
  assert.deepEqual(
    findUnownedCachePaths('path=.cache/build,other=.cache/tmp'),
    [
      { child: 'build', path: '.cache/build' },
      { child: 'tmp', path: '.cache/tmp' },
    ],
  )

  // Owned caches and globs are allowed.
  assert.deepEqual(findUnownedCachePaths('.cache/vowen/state'), [])
  assert.deepEqual(findUnownedCachePaths('.cache/repo/tools'), [])
  assert.deepEqual(findUnownedCachePaths('.cache/* .cache/? .cache/[ab]'), [])

  // Trailing separator or invalid prefix/suffix boundaries are ignored.
  assert.deepEqual(findUnownedCachePaths('.cache/'), [])
  assert.deepEqual(findUnownedCachePaths('".cache/"'), [])
  assert.deepEqual(findUnownedCachePaths('.cache-file/foo'), [])
  assert.deepEqual(findUnownedCachePaths('not.cache/foo'), [])
  assert.deepEqual(findUnownedCachePaths('.cache'), [])

  // External cache prefixes are ignored.
  assert.deepEqual(findUnownedCachePaths('/tmp/.cache/pip'), [])
  assert.deepEqual(findUnownedCachePaths('~/sub/.cache/pip'), [])
  assert.deepEqual(findUnownedCachePaths('$HOME/sub/.cache/pip'), [])
  assert.deepEqual(findUnownedCachePaths('${HOME}/sub/.cache/pip'), [])
  assert.deepEqual(findUnownedCachePaths('$RUNNER_TEMP/.cache/pip'), [])
  assert.deepEqual(findUnownedCachePaths('${TMPDIR}/sub/.cache/pip'), [])
  assert.deepEqual(findUnownedCachePaths('$XDG_CACHE_HOME/.cache/pip'), [])
  assert.deepEqual(
    findUnownedCachePaths('${{ runner.temp }}/work/.cache/pip'),
    [],
  )
  assert.deepEqual(findUnownedCachePaths('C:\\.cache\\pip'), [])
  assert.deepEqual(findUnownedCachePaths('D:/.cache/pip'), [])
})

test('findUnownedCachePaths respects shell comments and quotes', () => {
  // Hash outside quotes starts a comment.
  assert.deepEqual(findUnownedCachePaths('echo ok # .cache/ignored'), [])
  // Hash inside single or double quotes (with escaped quotes) is preserved.
  assert.deepEqual(
    findUnownedCachePaths('echo "a \\" # b" .cache/flagged # .cache/ignored'),
    [{ child: 'flagged', path: '.cache/flagged' }],
  )
  assert.deepEqual(findUnownedCachePaths("echo '# keep' '.cache/quoted'"), [
    { child: 'quoted', path: '.cache/quoted' },
  ])
})

test('scanCacheOwnershipLines pushes Rule H findings and honors yaml option', t => {
  t.after(() => clearFindings())
  clearFindings()

  scanCacheOwnershipLines(
    [
      'name: Cache .cache/ignored-name',
      '  - description: Uses .cache/ignored-desc',
      'run: rm -rf .cache/custom',
      'ok: .cache/vowen/ok',
    ],
    '.github/workflows/ci.yml',
    { yaml: true },
  )

  const findings = getFindings()
  assert.equal(findings.length, 1)
  assert.deepEqual(findings[0], {
    rule: 'H',
    file: '.github/workflows/ci.yml',
    line: 3,
    snippet: 'run: rm -rf .cache/custom',
    message: 'Repository cache has no vowen or repo owner: .cache/custom',
    fix: 'Move the cache under .cache/vowen/custom for vowen runtime state or .cache/repo/custom for repository tooling state.',
  })

  clearFindings()
  scanCacheOwnershipLines(
    ['description: .cache/not-yaml-mode'],
    'scripts/build.sh',
  )
  assert.equal(getFindings().length, 1)
  assert.equal(getFindings()[0]?.line, 1)
})
