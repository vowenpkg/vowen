import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from '../../catalog/cli/prim/src/acorn-wasm.mts'
import {
  classifySource,
  describeSource,
  formatLintFindings,
  lintSource,
  buildLineStarts,
  lineColumnAt,
} from '../../catalog/cli/prim/src/lint.mts'

function fixture(
  t: { after: (fn: () => void) => void },
  files: Record<string, string> = {},
) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-report-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(root, name)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  return root
}
function report(code: string, values: Record<string, unknown> = {}) {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `const { fail, report, reportLint, reportMod } = await import(process.argv[1]); const values = JSON.parse(process.argv[2]); ${code}`,
      new URL('../../catalog/cli/prim/src/report.mts', import.meta.url).href,
      JSON.stringify(values),
    ],
    { encoding: 'utf8', timeout: 30_000 },
  )
}
const lintFinding = {
  rule: 'ctor-rename',
  file: 'src/example.mts',
  line: 2,
  column: 9,
  name: 'Array',
  expected: 'ArrayCtor',
  source: 'primordials',
}
const auditFinding = {
  file: 'src/example.mts',
  line: 2,
  column: 9,
  primordial: 'ObjectKeys',
  pattern: 'Object.keys(value)',
  kind: 'covered',
}

test('reporters keep JSON on stdout, human diagnostics separate, and real failure exit codes', () => {
  const fatal = report('fail("fixture failure")')
  assert.equal(fatal.status, 1)
  assert.equal(fatal.stdout, '')
  assert.equal(fatal.stderr, 'prim: fixture failure\n')
  const audit = report(
    'report([values.finding], true, "example", "audit", ["bad.js"], ["bad.ts"])',
    { finding: auditFinding },
  )
  assert.equal(audit.status, 0)
  assert.equal(audit.stderr, '')
  assert.deepEqual(JSON.parse(audit.stdout), {
    targetName: 'example',
    mode: 'audit',
    count: 1,
    findings: [auditFinding],
    parseFailures: 1,
    parseFailureFiles: ['bad.js'],
    stripFailures: 1,
    stripFailureFiles: ['bad.ts'],
  })
  const empty = report('report([], true, "example", "gaps")')
  assert.equal(JSON.parse(empty.stdout).parseFailures, 0)
  assert.equal(JSON.parse(empty.stdout).stripFailures, 0)
  const human = report('report([values.finding], false, "example", "audit")', {
    finding: auditFinding,
  })
  assert.equal(human.stderr, '')
  assert.ok(human.stdout.includes('replace 1× with `ObjectKeys`'))
  assert.ok(human.stdout.includes('src/example.mts:2'))
  const lintJson = report('reportLint([values.finding], true, "example")', {
    finding: lintFinding,
  })
  assert.deepEqual(JSON.parse(lintJson.stdout), {
    targetName: 'example',
    mode: 'lint',
    count: 1,
    findings: [lintFinding],
  })
  const lintHuman = report('reportLint([], false, "example")')
  assert.equal(lintHuman.stdout, 'example: no lint violations.\n')
})

test('mod reports distinguish previews, applied results, empty results, and validation rejection', () => {
  const result = {
    filesChanged: 2,
    rewriteCount: 3,
    skipped: 1,
    files: [
      { file: 'src/a.mjs', rewrites: 2, importAdded: true },
      { file: 'src/b.mjs', rewrites: 1, importAdded: false },
    ],
  }
  const preview = report('reportMod(values.result, false, false)', { result })
  assert.equal(preview.status, 0)
  assert.equal(
    preview.stdout,
    'mod: Would write 3 rewrite(s) across 2 file(s).\nmod: skipped 1 candidate(s) — pass --include-guessed to rewrite receiver-guessed sites too.\nmod: dry run — pass --apply to write changes.\n  src/a.mjs: 2 rewrite(s), import added: yes\n  src/b.mjs: 1 rewrite(s), import added: no\n',
  )
  const applied = report('reportMod(values.result, false, true, true)', {
    result: { ...result, skipped: 0 },
  })
  assert.equal(
    applied.stdout,
    'mod: Wrote 3 rewrite(s) across 2 file(s).\n  src/a.mjs: 2 rewrite(s), import added: yes\n  src/b.mjs: 1 rewrite(s), import added: no\n',
  )
  const machine = report('reportMod(values.result, true, true)', { result })
  assert.deepEqual(JSON.parse(machine.stdout), { applied: true, ...result })
  const none = report('reportMod({ rewriteCount: 0 }, false, false)')
  assert.equal(none.stdout, 'mod: no rewrites needed.\n')
  const finding = {
    kind: 'self-import',
    file: 'src/example.mjs',
    message: 'Self import rejected',
    detail: 'helper imports itself',
  }
  const rejected = report(
    'reportMod({ validationFailed: true, validationFindings: [values.finding] }, false, true)',
    { finding },
  )
  assert.equal(rejected.status, 1)
  assert.equal(rejected.stdout, '')
  assert.ok(rejected.stderr.includes('[self-import] src/example.mjs'))
  assert.ok(rejected.stderr.includes('helper imports itself'))
  const json = report(
    'reportMod({ validationFailed: true, validationFindings: [values.finding] }, true, true)',
    { finding: { ...finding, detail: undefined } },
  )
  assert.equal(json.status, 1)
  assert.equal(json.stderr, '')
  assert.deepEqual(JSON.parse(json.stdout), {
    applied: false,
    validationFailed: true,
    validationFindings: [
      {
        kind: 'self-import',
        file: 'src/example.mjs',
        message: 'Self import rejected',
      },
    ],
  })
  const unspecified = report(
    'reportMod({ validationFailed: true }, true, true)',
  )
  assert.equal(unspecified.status, 1)
  assert.deepEqual(JSON.parse(unspecified.stdout), {
    applied: false,
    validationFailed: true,
  })
})

test('diff previews produce an applicable patch while leaving source bytes unchanged', t => {
  const source = 'const original = 1\n'
  const replacement = 'const replacement = 2\n'
  const root = fixture(t, { 'entry.mjs': source })
  const absPath = path.join(root, 'entry.mjs')
  const result = {
    filesChanged: 1,
    rewriteCount: 1,
    skipped: 0,
    files: [{ file: 'entry.mjs', rewrites: 1, importAdded: false }],
    plans: [
      {
        absPath: path.join(root, 'missing.mjs'),
        relPath: 'missing.mjs',
        newSource: 'ignored',
      },
      { absPath, relPath: 'entry.mjs', newSource: replacement },
    ],
  }
  const preview = report('reportMod(values.result, false, false, true)', {
    result,
  })
  assert.equal(preview.status, 0)
  assert.equal(preview.stderr, '')
  const patchStart = preview.stdout.indexOf('Index: entry.mjs')
  assert.ok(patchStart >= 0)
  const require = createRequire(import.meta.url)
  const { applyPatch } = require('../../catalog/cli/prim/vendor/diff/index.js')
  assert.equal(
    applyPatch(source, preview.stdout.slice(patchStart)),
    replacement,
  )
  assert.equal(readFileSync(absPath, 'utf8'), source)
  const noPlans = report('reportMod(values.result, false, false, true)', {
    result: { ...result, plans: undefined },
  })
  assert.equal(noPlans.status, 0)
  assert.equal(noPlans.stdout.includes('Index:'), false)
})

function expression(source: string) {
  type Expression = Parameters<typeof classifySource>[0]
  const ast = parse('const value = ' + source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
  }) as { body: Array<{ declarations: Array<{ init: Expression }> }> }
  return ast.body[0].declarations[0].init
}

test('lint source classification uses actual identifier and require AST shapes', () => {
  const sources = new Set(['primordials', 'safe-references'])
  const cases = [
    ['primordials', 'primordials', 'primordials'],
    ['unrelated', undefined, 'unrelated'],
    ['require("primordials")', 'primordials', "require('primordials')"],
    [
      'require("internal/runtime/safe-references")',
      'internal/runtime/safe-references',
      "require('internal/runtime/safe-references')",
    ],
    ['require("node:path")', undefined, "require('node:path')"],
    ['require(specifier)', undefined, 'CallExpression'],
    ['require()', undefined, 'CallExpression'],
    ['load("primordials")', undefined, 'CallExpression'],
    ['holder.require("primordials")', undefined, 'CallExpression'],
    ['holder.value', undefined, 'MemberExpression'],
  ] as const
  for (const [source, expected, description] of cases) {
    const node = expression(source)
    assert.equal(classifySource(node, sources), expected, source)
    assert.equal(describeSource(node), description, source)
  }
  assert.equal(classifySource(expression('require(7)'), sources), undefined)
  assert.equal(classifySource(undefined, sources), undefined)
  assert.equal(describeSource(undefined), '<unknown>')
  const starts = buildLineStarts('a\nbb\nccc')
  assert.deepEqual(lineColumnAt(starts, 0), { line: 1, column: 1 })
  assert.deepEqual(lineColumnAt(starts, 3), { line: 2, column: 2 })
  assert.deepEqual(lineColumnAt(starts, 6), { line: 3, column: 2 })
})

test('lint walks only selected owned sources and reports exact alias/location contracts', t => {
  const root = fixture(t, {
    'main.mjs':
      '// leading\nconst { Array, Set: Wrong, Map: MapCtor, keys, ...rest } = primordials',
    'nested/require.cjs':
      'const { Promise: P } = require("internal/runtime/safe-references")',
    'correct.mjs':
      'const { Map: MapCtor, Set: SetCtor, keys } = primordials; for (const { Array } of values) {}',
    'unrelated.mjs':
      'const { Array } = ordinary; const value = primordials; const { ["Array"]: A } = primordials',
    'broken.mjs': 'const { = =',
    'broken.mts': 'const value: =',
    'notes.txt': 'const { Array } = primordials',
    'node_modules/hidden.mjs': 'const { Array } = primordials',
    'external/hidden.mjs': 'const { Array } = primordials',
    '.cache/hidden.mjs': 'const { Array } = primordials',
  })
  const found = lintSource({ targetRoot: root, scanDir: root })
  assert.deepEqual(
    found.map(finding => [
      finding.file.split(path.sep).join('/'),
      finding.name,
      finding.expected,
      finding.line,
      finding.column,
      finding.source,
    ]),
    [
      ['main.mjs', 'Array', 'ArrayCtor', 2, 9, 'primordials'],
      ['main.mjs', 'Set', 'SetCtor', 2, 16, 'primordials'],
      [
        'nested/require.cjs',
        'Promise',
        'PromiseCtor',
        1,
        9,
        "require('internal/runtime/safe-references')",
      ],
    ],
  )
  assert.equal(
    formatLintFindings([], { targetName: 'example' }),
    'example: no lint violations.\n',
  )
  assert.equal(
    formatLintFindings([lintFinding], { targetName: 'example' }),
    'example (lint): 1 violation(s)\n\n  [ctor-rename] src/example.mts:2:9  destructured `Array` from primordials; expected `Array: ArrayCtor`\n',
  )
  const custom = fixture(t, {
    'vendor/ignored.mjs': 'const { Array } = custom',
    'generated.mjs': 'const { Array } = custom',
    'src/owned.cts': 'const { Array: Wrong } = custom; const value: number = 1',
  })
  const selected = lintSource({
    targetRoot: custom,
    scanDir: custom,
    skipDirs: ['vendor'],
    skipFiles: ['generated.mjs'],
    primordialSources: ['custom'],
  })
  assert.equal(selected.length, 1)
  assert.equal(selected[0].file, path.join('src', 'owned.cts'))
  assert.equal(selected[0].expected, 'ArrayCtor')
})
