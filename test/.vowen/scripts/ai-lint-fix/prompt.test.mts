import assert from 'node:assert/strict'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  bucketFindings,
  buildPrompt,
  renderFindings,
  renderRuleGuidance,
} from '../../../../.vowen/scripts/ai-lint-fix/prompt.mts'

test('bucketFindings filters generated paths, non-errors, missing ruleIds, and non-AI rules', () => {
  const result = bucketFindings([
    {
      filePath: 'dist/bundle.js',
      messages: [
        {
          column: 1,
          line: 1,
          message: 'generated file finding',
          ruleId: 'vowen/inclusive-language',
          severity: 2,
        },
      ],
    },
    {
      filePath: 'src/warnings-only.mts',
      messages: [
        {
          column: 1,
          line: 2,
          message: 'warn tier',
          ruleId: 'vowen/inclusive-language',
          severity: 1,
        },
        {
          column: 1,
          line: 3,
          message: 'missing rule id',
          severity: 2,
        },
        {
          column: 1,
          line: 4,
          message: 'non-AI rule',
          ruleId: 'eslint/no-unused-vars',
          severity: 2,
        },
      ],
    },
    {
      filePath: 'src/target.mts',
      messages: [
        {
          column: 5,
          line: 10,
          message: 'warning ignored',
          ruleId: 'vowen/prefer-undefined-over-null',
          severity: 1,
        },
        {
          column: 3,
          line: 12,
          message: 'use async spawn',
          ruleId: 'vowen/prefer-async-spawn',
          severity: 2,
        },
        {
          column: 7,
          line: 20,
          message: 'use undefined',
          ruleId: 'vowen/prefer-undefined-over-null',
          severity: 2,
        },
      ],
    },
  ])

  assert.equal(result.size, 1)
  assert.deepEqual(
    result.get('src/target.mts')?.map(item => item.ruleId),
    ['vowen/prefer-async-spawn', 'vowen/prefer-undefined-over-null'],
  )
})

test('renderFindings escapes XML special characters and collapses newlines', () => {
  assert.equal(renderFindings([]), '')

  const rendered = renderFindings([
    {
      column: 4,
      line: 15,
      message: 'Avoid <T> & >\nacross lines',
      ruleId: 'vowen/no-placeholders',
      severity: 2,
    },
    {
      column: 1,
      line: 20,
      message: 'Second finding',
      ruleId: 'vowen/inclusive-language',
      severity: 2,
    },
  ])

  assert.equal(
    rendered,
    [
      '  <finding rule="vowen/no-placeholders" line="15" column="4">Avoid &lt;T&gt; &amp; &gt; across lines</finding>',
      '  <finding rule="vowen/inclusive-language" line="20" column="1">Second finding</finding>',
    ].join('\n'),
  )
})

test('renderRuleGuidance deduplicates, sorts, and skips unknown or missing rule IDs', () => {
  assert.equal(renderRuleGuidance([]), '')
  assert.equal(
    renderRuleGuidance([
      { column: 1, line: 1, message: 'no rule', severity: 2 },
      {
        column: 1,
        line: 2,
        message: 'unknown',
        ruleId: 'unknown/rule',
        severity: 2,
      },
    ]),
    '',
  )

  const guidance = renderRuleGuidance([
    {
      column: 1,
      line: 1,
      message: 'placeholder',
      ruleId: 'vowen/no-placeholders',
      severity: 2,
    },
    {
      column: 1,
      line: 2,
      message: 'unknown',
      ruleId: 'unknown/rule',
      severity: 2,
    },
    {
      column: 1,
      line: 3,
      message: 'inclusive',
      ruleId: 'vowen/inclusive-language',
      severity: 2,
    },
    {
      column: 1,
      line: 4,
      message: 'duplicate inclusive',
      ruleId: 'vowen/inclusive-language',
      severity: 2,
    },
  ])

  const lines = guidance.split('\n')
  assert.equal(lines[0], '<rules>')
  assert.equal(lines.at(-1), '</rules>')
  assert.equal(lines.length, 4)
  assert.ok(lines[1]!.startsWith('  <rule id="vowen/inclusive-language">'))
  assert.ok(lines[2]!.startsWith('  <rule id="vowen/no-placeholders">'))
})

test('buildPrompt assembles relative file path, findings, rules, and instructions', () => {
  // oxlint-disable-next-line vowen/no-process-cwd-in-scripts-hooks -- matches buildPrompt relative path expectation
  const targetFile = path.join(process.cwd(), 'src', 'sample.mts')
  const prompt = buildPrompt(targetFile, [
    {
      column: 2,
      line: 8,
      message: 'Implement placeholder',
      ruleId: 'vowen/no-placeholders',
      severity: 2,
    },
  ])

  const expectedRel = path.join('src', 'sample.mts')
  assert.ok(prompt.includes(`<file>${expectedRel}</file>`))
  assert.ok(prompt.includes('<role>'))
  assert.ok(prompt.includes('<findings>'))
  assert.ok(
    prompt.includes(
      '  <finding rule="vowen/no-placeholders" line="8" column="2">Implement placeholder</finding>',
    ),
  )
  assert.ok(prompt.includes('  <rule id="vowen/no-placeholders">'))
  assert.ok(
    prompt.includes(
      `<step n="1">Use the Read tool to view ${expectedRel} in full.`,
    ),
  )
  assert.ok(prompt.includes(`<constraint>Edit only ${expectedRel}.`))
  assert.ok(prompt.includes('<reminders>'))
  assert.ok(prompt.includes('<output>'))
})
