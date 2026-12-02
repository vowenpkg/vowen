import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  parseInlineArray,
  stripYamlScalar,
} from '../../../../packages/check/codify/ast-grep-yaml.mts'
import {
  checkAstGrepConfig,
  checkAstGrepConfigText,
  checkAstGrepRuleText,
  isSafeRelativeDir,
  parseSgConfigDirs,
  runCheckAstGrepConfigCli,
} from '../../../../packages/check/codify/check-ast-grep-config.mts'

function writeFixture(root: string, rel: string, content: string): void {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

test('isSafeRelativeDir and parseSgConfigDirs handle block lists, inline arrays, comments, and unsafe paths', () => {
  assert.equal(isSafeRelativeDir('.config/ast-grep/rules'), true)
  assert.equal(isSafeRelativeDir(''), false)
  assert.equal(isSafeRelativeDir('/etc/ast-grep'), false)
  assert.equal(isSafeRelativeDir('C:\\ast-grep'), false)
  assert.equal(isSafeRelativeDir('C:ast-grep'), false)
  assert.equal(isSafeRelativeDir('../outside'), false)
  assert.equal(isSafeRelativeDir('rules/../outside'), false)

  const blockYaml = [
    '# comment',
    'ruleDirs:',
    '  not-a-list-item',
    '  - ".config/ast-grep/rules"',
    '  - rules/extra # inline comment',
    'utilDirs:',
    "  - '.config/ast-grep/utils'",
    'testConfigs:',
    '  - testDir: .config/ast-grep/rule-tests',
    '  - id: nested',
    '    testDir: tests/sg',
    'otherKey: ignored',
    '  - ignored-entry',
  ].join('\n')
  assert.deepEqual(parseSgConfigDirs(blockYaml), {
    ruleDirs: ['.config/ast-grep/rules', 'rules/extra'],
    utilDirs: ['.config/ast-grep/utils'],
    testDirs: ['.config/ast-grep/rule-tests', 'tests/sg'],
  })

  const inlineYaml = [
    'ruleDirs: [rules/a, "rules/b"]',
    'utilDirs: [utils]',
  ].join('\n')
  assert.deepEqual(parseSgConfigDirs(inlineYaml), {
    ruleDirs: ['rules/a', 'rules/b'],
    utilDirs: ['utils'],
    testDirs: [],
  })

  assert.deepEqual(parseSgConfigDirs('ruleDirs: []\nutilDirs: []\n'), {
    ruleDirs: [],
    utilDirs: [],
    testDirs: [],
  })

  // Zero-indent sequences, quoted values with trailing comments, and flow testConfigs
  const compactYaml = [
    '---',
    'ruleDirs:',
    '- ".config/ast-grep/rules" # quoted with comment',
    "- 'rules/extra' # single-quoted with comment",
    'utilDirs:',
    '- utils',
    'testConfigs:',
    '- { testDir: "rule-tests", snapshotDir: snaps }',
    '- testDir: more-tests',
    '  snapshotDir: custom-snaps',
  ].join('\n')
  assert.deepEqual(parseSgConfigDirs(compactYaml), {
    ruleDirs: ['.config/ast-grep/rules', 'rules/extra'],
    utilDirs: ['utils'],
    testDirs: ['rule-tests', 'more-tests'],
  })

  assert.deepEqual(
    parseSgConfigDirs('testConfigs: [{ testDir: inline-tests }]\n'),
    {
      ruleDirs: [],
      utilDirs: [],
      testDirs: ['inline-tests'],
    },
  )
})

test('checkAstGrepConfigText and checkAstGrepRuleText flag missing, invalid, and disabled fields', () => {
  assert.deepEqual(
    checkAstGrepConfigText('ruleDirs:\n  - .config/ast-grep/rules\n'),
    [],
  )
  assert.deepEqual(
    checkAstGrepConfigText(
      'ruleDirs:\n  - ../escape\nutilDirs:\n  - /abs\n',
    ).map(v => v.rule),
    ['ast-grep-unsafe-dir', 'ast-grep-unsafe-dir'],
  )
  assert.deepEqual(
    checkAstGrepConfigText('utilDirs:\n  - utils\n').map(v => v.rule),
    ['ast-grep-missing-rule-dirs'],
  )

  const validRule = [
    'id: no-eval-call',
    'language: TypeScript',
    'severity: error',
    'message: Do not call eval().',
    'rule:',
    '  pattern: eval($$$ARGS)',
  ].join('\n')
  assert.deepEqual(checkAstGrepRuleText(validRule, 'r.yml', 'rule'), {
    id: 'no-eval-call',
    ids: ['no-eval-call'],
    violations: [],
  })

  assert.equal(stripYamlScalar('# only comment'), '')
  assert.equal(stripYamlScalar('"unclosed'), 'unclosed')
  assert.equal(stripYamlScalar('"a\\"b" # comment'), 'a\\"b')
  assert.deepEqual(parseInlineArray('not-an-array'), [])

  // Quoted scalars with trailing inline comments, escaped quotes, and block/next-line message
  const quotedAndMultilineRule = [
    'id: "quoted-rule" # inline comment',
    "language: 'TypeScript' # inline comment",
    'severity: "warning" # inline comment',
    'message: |',
    '  Avoid calling foo here.',
    '  Second line of message.',
    'not-a-key-line',
    'rule:',
    '  pattern: foo()',
  ].join('\n')
  assert.deepEqual(
    checkAstGrepRuleText(quotedAndMultilineRule, 'q.yml', 'rule'),
    {
      id: 'quoted-rule',
      ids: ['quoted-rule'],
      violations: [],
    },
  )

  const singleQuotedEscapedRule = [
    "id: 'escaped-rule'",
    'language: TypeScript',
    "message: 'Don''t call bar()'",
    'rule:',
    '  pattern: bar()',
  ].join('\n')
  assert.deepEqual(
    checkAstGrepRuleText(singleQuotedEscapedRule, 'sq.yml', 'rule').violations,
    [],
  )

  // Empty block scalar message must fail
  assert.deepEqual(
    checkAstGrepRuleText(
      'id: empty-msg\nlanguage: TypeScript\nmessage: |\nrule:\n  pattern: foo()\n',
      'em.yml',
      'rule',
    ).violations.map(v => v.rule),
    ['ast-grep-missing-message'],
  )

  // Multi-document YAML rule file catches errors in doc 1 (not masked by doc 2)
  const multiDocRules = [
    'id: first-rule',
    'language: TypeScript',
    'severity: off',
    'message: First rule.',
    'rule:',
    '  pattern: foo()',
    '---',
    'id: second-rule',
    'language: TypeScript',
    'severity: error',
    'message: Second rule.',
    'rule:',
    '  pattern: bar()',
    '...',
  ].join('\n')
  const multiDocResult = checkAstGrepRuleText(
    multiDocRules,
    'multi.yml',
    'rule',
  )
  assert.deepEqual(multiDocResult.ids, ['first-rule', 'second-rule'])
  assert.deepEqual(
    multiDocResult.violations.map(v => v.rule),
    ['ast-grep-disabled-rule'],
  )

  // Empty rule file is still flagged
  assert.ok(
    checkAstGrepRuleText('# comments only\n', 'empty.yml', 'rule').violations
      .length > 0,
  )

  // Empty inline lists valid: [] / invalid: [] must be flagged as empty rule tests
  assert.deepEqual(
    checkAstGrepRuleText(
      'id: no-eval-call\nvalid: []\ninvalid: []\n',
      'empty-test.yml',
      'test',
    ).violations.map(v => v.rule),
    ['ast-grep-empty-rule-test'],
  )
  assert.deepEqual(
    checkAstGrepRuleText(
      'id: no-eval-call\nvalid: ["ok()"]\ninvalid: ["eval(x)"]\n',
      'inline-test.yml',
      'test',
    ).violations,
    [],
  )

  const brokenRule = [
    '# comment',
    '---',
    'id: BadCamelCase',
    'severity: off',
  ].join('\n')
  assert.deepEqual(
    checkAstGrepRuleText(brokenRule, 'bad.yml', 'rule').violations.map(
      v => v.rule,
    ),
    [
      'ast-grep-invalid-rule-id',
      'ast-grep-missing-language',
      'ast-grep-missing-rule',
      'ast-grep-missing-message',
      'ast-grep-disabled-rule',
    ],
  )

  assert.deepEqual(
    checkAstGrepRuleText(
      'id: ok-id\nlanguage: TypeScript\nseverity: critical\nmessage: Hi\nrule:\n  pattern: foo\n',
      'sev.yml',
      'rule',
    ).violations.map(v => v.rule),
    ['ast-grep-invalid-severity'],
  )

  assert.deepEqual(
    checkAstGrepRuleText(
      'id: helper-one\nrule:\n  kind: string\n',
      'u.yml',
      'util',
    ).violations,
    [],
  )
  assert.deepEqual(
    checkAstGrepRuleText('id: BadUtil\n', 'u.yml', 'util').violations.map(
      v => v.rule,
    ),
    ['ast-grep-invalid-util'],
  )

  assert.deepEqual(
    checkAstGrepRuleText(
      'id: no-eval-call\nvalid:\n  - ok()\n',
      't.yml',
      'test',
    ).violations,
    [],
  )
  assert.deepEqual(
    checkAstGrepRuleText('id: BadId\n', 't.yml', 'test').violations.map(
      v => v.rule,
    ),
    ['ast-grep-invalid-rule-id', 'ast-grep-empty-rule-test'],
  )
})

test('checkAstGrepConfig validates temp fixtures, edge cases, CLI output, and live Vowen repo', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-sg-check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // Absent sgconfig
  const absent = checkAstGrepConfig(root)
  assert.equal(absent.ok, true)
  assert.equal(absent.present, false)
  assert.equal(runCheckAstGrepConfigCli([], root), 0)

  // Present sgconfig.yaml with missing dir, duplicates, orphan test, nested dirs, snapshots skip
  writeFixture(
    root,
    'sgconfig.yaml',
    [
      'ruleDirs:',
      '  - rules',
      '  - ../unsafe-dir',
      '  - missing-dir',
      'utilDirs:',
      '  - utils',
      'testConfigs:',
      '  - testDir: rule-tests',
    ].join('\n'),
  )
  const sampleRule = [
    'id: my-rule',
    'language: TypeScript',
    'severity: warning',
    'message: Warn on foo.',
    'rule:',
    '  pattern: foo()',
  ].join('\n')
  writeFixture(root, 'rules/a.yml', sampleRule)
  writeFixture(root, 'rules/nested/b.yaml', sampleRule)
  writeFixture(root, 'rules/__snapshots__/ignored.yml', 'id: Bad\n')
  writeFixture(
    root,
    'utils/u1.yml',
    'id: shared-util\nrule:\n  kind: identifier\n',
  )
  writeFixture(
    root,
    'utils/u2.yml',
    'id: shared-util\nrule:\n  kind: identifier\n',
  )
  writeFixture(
    root,
    'rule-tests/orphan.yml',
    'id: ghost-rule\ninvalid:\n  - foo()\n',
  )

  const badSummary = checkAstGrepConfig(root)
  assert.equal(badSummary.ok, false)
  assert.equal(badSummary.present, true)
  assert.deepEqual(
    badSummary.violations.map(v => v.rule),
    [
      'ast-grep-unsafe-dir',
      'ast-grep-missing-dir',
      'ast-grep-duplicate-rule-id',
      'ast-grep-invalid-util',
      'ast-grep-orphan-rule-test',
    ],
  )
  assert.equal(runCheckAstGrepConfigCli([], root), 1)
  assert.equal(runCheckAstGrepConfigCli(['--json'], root), 1)

  // Multi-document valid rule file + custom snapshotDir + trailing slash normalization
  const cleanRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-sg-multi-'))
  t.after(() => rmSync(cleanRoot, { recursive: true, force: true }))
  writeFixture(
    cleanRoot,
    'sgconfig.yml',
    [
      'ruleDirs:',
      '- rules/',
      'testConfigs:',
      '- testDir: rule-tests/',
      '  snapshotDir: custom-snaps',
    ].join('\n'),
  )
  writeFixture(
    cleanRoot,
    'rules/bundle.yml',
    [
      'id: rule-alpha',
      'language: TypeScript',
      'severity: error',
      'message: Avoid alpha.',
      'rule:',
      '  pattern: alpha()',
      '---',
      'id: rule-beta',
      'language: TypeScript',
      'severity: warning',
      'message: Avoid beta.',
      'rule:',
      '  pattern: beta()',
    ].join('\n'),
  )
  writeFixture(
    cleanRoot,
    'rule-tests/alpha-test.yml',
    'id: rule-alpha\nvalid:\n  - ok()\n',
  )
  writeFixture(
    cleanRoot,
    'rule-tests/beta-test.yml',
    'id: rule-beta\ninvalid:\n  - beta()\n',
  )
  writeFixture(
    cleanRoot,
    'rule-tests/custom-snaps/rule-alpha-snapshot.yml',
    'id: rule-alpha\nsnapshots: {}\n',
  )
  const cleanSummary = checkAstGrepConfig(cleanRoot)
  assert.equal(cleanSummary.ok, true, JSON.stringify(cleanSummary.violations))
  assert.equal(cleanSummary.checkedFiles, 4)

  // Intra-file duplicate rule ID + unsafe snapshotDir
  writeFixture(
    cleanRoot,
    'sgconfig.yml',
    'ruleDirs:\n  - rules\ntestConfigs:\n  - testDir: rule-tests\n    snapshotDir: ../escape\n',
  )
  writeFixture(
    cleanRoot,
    'rules/bundle.yml',
    [
      'id: dup-in-file',
      'language: TypeScript',
      'message: First.',
      'rule:',
      '  pattern: a()',
      '---',
      'id: dup-in-file',
      'language: TypeScript',
      'message: Second.',
      'rule:',
      '  pattern: b()',
    ].join('\n'),
  )
  const dupSummary = checkAstGrepConfig(cleanRoot)
  assert.ok(dupSummary.violations.some(v => v.rule === 'ast-grep-unsafe-dir'))
  assert.ok(
    dupSummary.violations.some(v => v.rule === 'ast-grep-duplicate-rule-id'),
  )

  // Live Vowen repo passes
  const live = checkAstGrepConfig()
  assert.equal(live.ok, true, JSON.stringify(live.violations))
  assert.equal(live.present, true)
  assert.ok(live.checkedFiles >= 8)
  assert.equal(runCheckAstGrepConfigCli([]), 0)

  const cli = spawnSync(
    process.execPath,
    ['packages/check/codify/check-ast-grep-config.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(cli.status, 0, cli.stderr)
  assert.match(cli.stdout, /sgconfig\.yml/u)
})
