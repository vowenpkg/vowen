import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { runTask } from '../../../../packages/check/repo/commands.mts'
import {
  filterProjectFindings,
  parseCppOptOutput,
  parseDeoptMarkdown,
  parseGoEscapeOutput,
  runDeoptCheck,
} from '../../../../packages/check/repo/deopt.mts'

const SAMPLE_REPORT = `# Deoptimization report

## deopt: wrong map  (high)
Keep object shapes monomorphic.

- npm/acorn-ag/lib/native-source.mjs:405:12  decodeCompactFileNativeInto
- node_modules/vitest/dist/index.js:10:4  run

## ic: polymorphic  (medium)

- scripts/validate/deopt/js.mts:62:7  scanFile
- node:fs:120:5
`

test('parseDeoptMarkdown, parseGoEscapeOutput, and parseCppOptOutput extract structured findings', () => {
  assert.deepEqual(
    parseDeoptMarkdown('# Deoptimization report\n\nNo deoptimizations found.\n'),
    [],
  )
  assert.equal(parseDeoptMarkdown(SAMPLE_REPORT).length, 4)
  assert.deepEqual(
    parseGoEscapeOutput(
      'src/parser.go:88:12: node escapes to heap\nsrc/lexer.go:19:6: cannot inline nextToken',
    ).map(f => f.issue),
    ['go: heap escape', 'go: inline missed'],
  )
  assert.deepEqual(
    parseCppOptOutput(
      'src/parser.cpp:12:5: warning: unnecessary copy\nsrc/parser.cpp:30:9: remark: not inlined',
    ).map(f => f.severity),
    ['high', 'medium'],
  )
})

test('filterProjectFindings filters external paths and non-matching severities', () => {
  const parsed = parseDeoptMarkdown(SAMPLE_REPORT)
  const filtered = filterProjectFindings(parsed, {
    include: ['npm/acorn-ag/', 'scripts/'],
    ignore: ['node_modules/', 'test/'],
    severities: new Set(['high']),
  })
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0]?.file, 'npm/acorn-ag/lib/native-source.mjs')
})

test('runDeoptCheck and runTask support opt-in skipping, --strict, and all language subcommands', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vowen-deopt-'))
  try {
    assert.equal(runDeoptCheck(root, []), 0)
    mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true })
    writeFileSync(path.join(root, 'node_modules/.bin/deopt'), '', 'utf8')
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/deopt.json'),
      JSON.stringify({
        include: ['npm/acorn-ag/', 'scripts/'],
        ignore: ['node_modules/'],
        failOnSeverities: ['high'],
        targets: [
          {
            name: 'deopt-js',
            lang: 'js',
            mode: 'deopt-js',
            command: ['node', 'scripts/validate/deopt/js.mts'],
            maxFindings: 0,
          },
        ],
      }),
      'utf8',
    )

    const runner = () => ({ status: 0, stdout: SAMPLE_REPORT, stderr: '' })
    assert.equal(runDeoptCheck(root, [], { lang: 'js', runProcess: runner }), 0)
    assert.equal(
      runDeoptCheck(root, ['--strict'], { lang: 'js', runProcess: runner }),
      1,
    )
    assert.equal(
      runTask('check:deopt:cpp', [], root, {
        tasks: {},
        testPatterns: [],
        fuzzPatterns: [],
      }),
      0,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
