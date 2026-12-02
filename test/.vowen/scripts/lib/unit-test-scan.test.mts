import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  MIN_HOOK_CASES,
  countTestCases,
  findHookTest,
  findRuleTests,
  hasBothRuleArms,
  listEnforcerDirs,
} from '../../../../.vowen/scripts/lib/unit-test-scan.mts'
import {
  HOOK_TEST_DIRS,
  LINT_RULE_TEST_DIRS,
  REPO_ROOT,
} from '../../../../.vowen/scripts/paths.mts'

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-unit-test-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('MIN_HOOK_CASES is 2', () => {
  assert.equal(MIN_HOOK_CASES, 2)
})

test('listEnforcerDirs handles missing dirs, non-dirs, hidden/_shared entries, files, and dangling symlinks', t => {
  const root = createTempDir(t)

  assert.deepEqual(listEnforcerDirs(path.join(root, 'does-not-exist')), [])

  const notADir = path.join(root, 'file.txt')
  writeFileSync(notADir, 'hello', 'utf8')
  assert.deepEqual(listEnforcerDirs(notADir), [])

  const enforcersDir = path.join(root, 'enforcers')
  mkdirSync(path.join(enforcersDir, '_shared'), { recursive: true })
  mkdirSync(path.join(enforcersDir, '.hidden'), { recursive: true })
  mkdirSync(path.join(enforcersDir, 'alpha'), { recursive: true })
  mkdirSync(path.join(enforcersDir, 'beta'), { recursive: true })
  writeFileSync(path.join(enforcersDir, 'readme.md'), 'docs', 'utf8')
  symlinkSync(
    path.join(enforcersDir, 'missing-target'),
    path.join(enforcersDir, 'dangling-link'),
  )

  assert.deepEqual(listEnforcerDirs(enforcersDir).toSorted(), ['alpha', 'beta'])
})

test('findHookTest resolves direct and index.test.mts hook tests relative to repoRoot', t => {
  const tempRepo = createTempDir(t)
  const firstRel = path.relative(REPO_ROOT, HOOK_TEST_DIRS[0]!)
  const secondRel = path.relative(REPO_ROOT, HOOK_TEST_DIRS[1]!)

  assert.equal(findHookTest(tempRepo, 'missing-hook'), undefined)

  const directFile = path.join(tempRepo, firstRel, 'direct-hook.test.mts')
  mkdirSync(path.dirname(directFile), { recursive: true })
  writeFileSync(directFile, 'test("ok", () => {})', 'utf8')
  assert.equal(findHookTest(tempRepo, 'direct-hook'), directFile)

  const indexFile = path.join(
    tempRepo,
    secondRel,
    'nested-hook',
    'index.test.mts',
  )
  mkdirSync(path.dirname(indexFile), { recursive: true })
  writeFileSync(indexFile, 'test("ok", () => {})', 'utf8')
  assert.equal(findHookTest(tempRepo, 'nested-hook'), indexFile)
})

test('findRuleTests collects all matching rule tests across recognized directories', t => {
  const tempRepo = createTempDir(t)
  assert.deepEqual(findRuleTests(tempRepo, 'no-foo'), [])

  const firstRel = path.relative(REPO_ROOT, LINT_RULE_TEST_DIRS[0]!)
  const secondRel = path.relative(REPO_ROOT, LINT_RULE_TEST_DIRS[1]!)

  const firstFile = path.join(tempRepo, firstRel, 'no-foo.test.mts')
  const secondFile = path.join(tempRepo, secondRel, 'no-foo', 'index.test.mts')
  mkdirSync(path.dirname(firstFile), { recursive: true })
  mkdirSync(path.dirname(secondFile), { recursive: true })
  writeFileSync(firstFile, 'test("unit", () => {})', 'utf8')
  writeFileSync(secondFile, 'test("integration", () => {})', 'utf8')

  assert.deepEqual(findRuleTests(tempRepo, 'no-foo'), [firstFile, secondFile])
})

test('countTestCases counts it/test and .each cases and returns 0 when absent', () => {
  assert.equal(
    countTestCases('const x = 1\n// test("commented", () => {})\n'),
    0,
  )

  const sample = [
    "test('a', () => {})",
    "  it('b', () => {})",
    '  test.each([1, 2])("c %i", () => {})',
    'it.each([3])(',
    '  "d",',
    '  () => {},',
    ')',
    '// test("ignored", () => {})',
  ].join('\n')

  assert.equal(countTestCases(sample), 4)
})

test('hasBothRuleArms requires non-empty valid and invalid arrays after skipping trivia', () => {
  assert.equal(hasBothRuleArms('const x = 1'), false)

  assert.equal(
    hasBothRuleArms(`
      tester.run('rule', rule, {
        valid: [],
        invalid: [{ code: 'bad()', errors: [{ messageId: 'err' }] }],
      })
    `),
    false,
  )

  assert.equal(
    hasBothRuleArms(`
      tester.run('rule', rule, {
        valid: [
          // only a line comment
          /* only a block comment */
        ],
        invalid: [{ code: 'bad()' }],
      })
    `),
    false,
  )

  assert.equal(
    hasBothRuleArms(`
      tester.run('rule', rule, {
        valid: ['good()'],
        invalid: [/* empty */],
      })
    `),
    false,
  )

  assert.equal(
    hasBothRuleArms(`
      tester.run('first', rule, { valid: [] })
      tester.run('second', rule, {
        valid: [
          // leading line comment
          /* leading block comment */
          'ok()',
        ],
        invalid: [
          /* comment */
          { code: 'bad()', errors: [{ messageId: 'err' }] },
        ],
      })
    `),
    true,
  )

  // Unterminated line comment and block comment inside arm arrays hit EOF branches.
  assert.equal(hasBothRuleArms('valid: [ // eof line comment'), false)
  assert.equal(
    hasBothRuleArms(
      'valid: [\n  "ok"\n]\ninvalid: [ /* unclosed block comment',
    ),
    true,
  )
  assert.equal(
    hasBothRuleArms('valid: [ // unclosed line comment\n\ninvalid: ["bad"]'),
    true,
  )
  assert.equal(
    hasBothRuleArms('valid: ["ok"]\ninvalid: [ // unclosed at eof'),
    true,
  )
})
