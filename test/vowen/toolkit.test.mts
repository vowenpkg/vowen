import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { plan, apply } from '../../src/vowen/plan.mjs'
import { SOURCE, render } from '../../src/vowen/catalog.mjs'
import { buildSnapshot } from '../../src/vowen/snapshot.mjs'
import { codemodPlan, applyCodemod } from '../../src/vowen/codemod.mjs'
function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function cli(root, ...args) {
  return spawnSync(
    process.execPath,
    [path.join(SOURCE, 'dist/bin/vowen.mjs'), ...args, '--root', root],
    { encoding: 'utf8' },
  )
}
test('planning is read-only; selected dependencies are generated; repeat apply is unchanged', async t => {
  const root = fixture(t)
  const proposal = plan(root, ['utility/arrays/unique'])
  assert.deepEqual(readdirSync(root), [])
  assert.ok(proposal.snippets.includes('utility/primordials/map-set'))
  apply(proposal)
  const { arrayUnique } = await import(
    pathToFileURL(path.join(root, 'scripts/vowen/lib/arrays/unique.mjs'))
  )
  assert.deepEqual(arrayUnique([1, 1, 2]), [1, 2])
  assert.deepEqual(apply(plan(root)), [])
})
test('local edits and edits after preview are protected before any writes', t => {
  const root = fixture(t)
  apply(plan(root, ['utility/sha256']))
  const managedFile = path.join(root, 'scripts/vowen/lib/sha256.mjs')
  chmodSync(managedFile, 0o644)
  writeFileSync(managedFile, 'local edits')
  const conflict = plan(root, ['utility/read-json'])
  assert.throws(() => apply(conflict), /conflict/)
  assert.equal(readdirSync(path.join(root, 'scripts/vowen/lib')).length, 1)
  const fresh = fixture(t)
  const proposal = plan(fresh, ['settings/editorconfig'])
  writeFileSync(path.join(fresh, '.editorconfig'), 'new edit')
  assert.throws(() => apply(proposal), /changed since preview/)
})
test('symlinked destinations cannot write outside the repository', t => {
  const root = fixture(t),
    outside = fixture(t)
  symlinkSync(outside, path.join(root, 'scripts'))
  assert.throws(() => plan(root, ['utility/run']), /symlink/)
  assert.deepEqual(readdirSync(outside), [])
})
test('existing settings are not overwritten; unknown snippets fail without writes', t => {
  const root = fixture(t)
  writeFileSync(path.join(root, '.editorconfig'), 'custom')
  assert.throws(() => apply(plan(root, ['settings/editorconfig'])), /conflict/)
  assert.throws(() => plan(root, ['utility/nonexistent']), /Unknown snippet/)
  assert.deepEqual(readdirSync(root), ['.editorconfig'])
})
test('Optique rejects unknown flags and apply/dry-run conflicts; preview writes nothing', t => {
  const root = fixture(t)
  spawnSync('git', ['init', root])
  assert.equal(
    cli(root, 'setup', '--snippets', 'utility/run', '--dry-run', '--json')
      .status,
    0,
  )
  assert.deepEqual(readdirSync(root), ['.git'])
  assert.notEqual(cli(root, 'inline', '--wat').status, 0)
  assert.notEqual(
    cli(root, 'inline', 'utility/run', '--apply', '--dry-run').status,
    0,
  )
  assert.notEqual(cli(root, 'setup', '--agent', 'invalid', '--apply').status, 0)
})
test('inline registry replacement contains its own build integration', async t => {
  const root = fixture(t)
  apply(plan(root, ['package/hasown']))
  const { default: hasOwn } = await import(
    pathToFileURL(path.join(root, 'scripts/vowen/packages/hasown/index.js'))
  )
  assert.equal(hasOwn({ a: 1 }, 'a'), true)
  assert.equal(hasOwn(Object.create({ a: 1 }), 'a'), false)
  const { vowenReplacements } = await import(
    pathToFileURL(path.join(root, 'scripts/vowen/build/rolldown.mjs'))
  )
  assert.equal(
    typeof vowenReplacements({ packages: ['hasown'] }).resolveId,
    'function',
  )
})
test('function codemod replaces exactly the selected marker and preserves surrounding code', t => {
  const root = fixture(t)
  writeFileSync(
    path.join(root, 'example.mjs'),
    '// vowen:inline array-unique\nconsole.log(arrayUnique([1,1,2]))\n',
  )
  const proposal = codemodPlan(root, 'array-unique', 'example.mjs')
  assert.equal(
    readFileSync(path.join(root, 'example.mjs'), 'utf8'),
    proposal.before,
  )
  applyCodemod(root, proposal)
  const result = spawnSync(process.execPath, [path.join(root, 'example.mjs')], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /1, 2/)
  assert.throws(
    () => codemodPlan(root, 'array-unique', 'example.mjs'),
    /exactly one/,
  )
  assert.throws(
    () => codemodPlan(root, 'array-unique', '../outside.js'),
    /Unsafe/,
  )
})
test('generated source hook and native snapshot preserve arguments, cwd, stdout and exit status', t => {
  const root = fixture(t)
  apply(plan(root, ['hook/check']))
  writeFileSync(
    path.join(root, 'check.cjs'),
    'console.log(process.argv[2]); process.exitCode = 7\n',
  )
  const direct = spawnSync(
    process.execPath,
    [
      path.join(root, 'scripts/vowen/hooks/dispatch.cjs'),
      'check',
      'check.cjs',
      'with spaces',
    ],
    { cwd: root, encoding: 'utf8' },
  )
  assert.equal(direct.status, 7)
  const built = buildSnapshot(root, path.join(root, 'home'))
  const fast = spawnSync(
    built.launcher,
    ['check', 'check.cjs', 'with spaces'],
    { cwd: root, encoding: 'utf8' },
  )
  assert.equal(fast.status, 7, fast.stderr)
  assert.equal(fast.stdout, direct.stdout)
  assert.notEqual(
    spawnSync(built.launcher, ['unknown'], { encoding: 'utf8' }).status,
    0,
  )
})
test('all generated catalog files have consistent destinations', () => {
  // Render each family together to catch accidental filename collisions.
  const { files } = render([
    'utility/sha256',
    'utility/arrays/unique',
    'package/hasown',
    'hook/check',
    'action/check',
  ])
  assert.ok(files.size > 10)
})
