import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runTask } from '../../../../packages/check/repo/commands.mts'
import {
  countSyllables,
  measureReadability,
  runDocsCheck,
  validateDocs,
} from '../../../../packages/check/repo/docs.mts'

function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'vowen-docs-check-'))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  return root
}

test('docs check enforces placement, links, 3rd-6th grade reading level, and Google style', () => {
  const root = makeRepo({
    '.vowen/notes.md': '# Bad\n\nDo not put markdown in .vowen.\n',
    'src/free-float.md': '# Stray\n\nNot in docs/.\n',
    'docs/bad.md': [
      '# Bad guide',
      '',
      "You can simply run this tool, e.g. with flags, and let's see what it will return.",
      'Click [here](./missing.md) for details.',
      'Phase 2 shipped on 2026-08-02.',
      'Notwithstanding heterogeneous architectural implementations, deterministic serialization methodologies necessitate comprehensive canonicalization of representational abstractions throughout multi-paradigm compilation infrastructure and cross-environment validation frameworks across every supported runtime target in this repository.',
      '',
    ].join('\n'),
  })
  try {
    const report = validateDocs(root)
    const kinds = new Set(report.errors.map(e => e.kind))
    assert.ok(kinds.has('placement'))
    assert.ok(kinds.has('link'))
    assert.ok(kinds.has('style'))
    assert.ok(kinds.has('readability'))
    assert.equal(runDocsCheck(root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('docs check passes clean guides and routes through commands.mts check:docs', () => {
  const root = makeRepo({
    'README.md':
      '# Sample tool\n\nYou run this tool on your code. It reads a file and prints the result fast. Check the output in your shell.\n',
    '.vowen/scripts/setup/disabled-ca-dir/README.md': '# Sentinel\n',
    'data/scripts-router.generated.md':
      '# Script Router\n\nYou run the right script from this list.\n',
  })
  try {
    assert.equal(countSyllables('code'), 1)
    assert.equal(countSyllables('parser'), 2)
    assert.ok(
      measureReadability(
        'You run this tool on a file. It prints each line fast. You check the result in your shell.\n',
      ).gradeLevel <= 6.0,
    )
    const code = runTask('check:docs', [], root, {
      tasks: {},
      testPatterns: [],
      fuzzPatterns: [],
    })
    assert.equal(code, 0)
    assert.throws(
      () =>
        runTask('check:docs', ['--bad'], root, {
          tasks: {},
          testPatterns: [],
          fuzzPatterns: [],
        }),
      /accepts only --all/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
