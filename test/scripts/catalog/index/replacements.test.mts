import assert from 'node:assert/strict'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const sourceRoot = path.resolve(
  new URL('../../../../', import.meta.url).pathname,
)
const sourceScript = path.join(
  sourceRoot,
  'scripts/catalog/index/replacements.mts',
)

function fixture(t: test.TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-replacements-'))
  mkdirSync(path.join(root, 'scripts/catalog'), { recursive: true })
  mkdirSync(path.join(root, 'packages/pasta/packages/a'), { recursive: true })
  mkdirSync(path.join(root, 'packages/pasta/packages/off'), { recursive: true })
  cpSync(
    sourceScript,
    path.join(root, 'scripts/catalog/index/replacements.mts'),
  )
  writeFileSync(
    path.join(root, 'packages/pasta/packages/manifest.json'),
    JSON.stringify({
      npm: [
        ['a', { name: '@vowen/a', package: 'a', directory: 'a' }],
        [
          'off',
          {
            name: '@vowen/off',
            package: 'off',
            directory: 'off',
            available: false,
          },
        ],
        [
          'missing',
          { name: '@vowen/missing', package: 'missing', directory: 'missing' },
        ],
      ],
    }),
  )
  writeFileSync(
    path.join(root, 'packages/pasta/packages/a/package.json'),
    JSON.stringify({ dependencies: { '@vowen/a': '1', external: '1' } }),
  )
  writeFileSync(
    path.join(root, 'packages/pasta/packages/a/index.mjs'),
    'export const a = true\n',
  )
  writeFileSync(
    path.join(root, 'src/vowen/catalog/manifest.json'),
    JSON.stringify({
      entries: [
        { id: 'module/old', files: {} },
        { id: 'package/old', files: {} },
        { id: 'build/rolldown', files: {} },
        { id: 'keep/me', files: {} },
      ],
    }),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function run(root: string) {
  return spawnSync(
    process.execPath,
    [path.join(root, 'scripts/catalog/index/replacements.mts')],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
    },
  )
}

test('package replacement index filters retired entries and maps local dependencies', t => {
  const root = fixture(t)
  const result = run(root)
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'src/vowen/catalog/manifest.json'), 'utf8'),
  )
  assert.deepEqual(
    manifest.entries.map(entry => entry.id),
    ['keep/me', 'package/a', 'build/rolldown'],
  )
  assert.deepEqual(manifest.entries[1].dependencies, [
    'build/rolldown',
    'package/a',
  ])
  assert.ok(manifest.entries[1].files['packages/a/index.mjs'])
})

test('package replacement index refuses symlinked package entries', t => {
  const root = fixture(t)
  const target = path.join(root, 'packages/pasta/packages/a/index.mjs')
  rmSync(target)
  symlinkSync('package.json', target)
  const result = run(root)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Symlink in registry/)
})
