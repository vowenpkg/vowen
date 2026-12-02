import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  crossPackageSiblingOf,
  extractPathCalls,
  extractStringLiterals,
  indexSourceLines,
  lineNumberAtOffset,
  pathCallTriggersRuleA,
  scanCodeFile,
  scanPathCallSites,
  scanTemplateLiteralSites,
  templateLiteralSegments,
  templateSegmentsTriggerRuleA,
} from '../../../../../.vowen/scripts/check/paths/scan-code.mts'
import {
  clearFindings,
  getFindings,
} from '../../../../../.vowen/scripts/check/paths/state.mts'

test('templateLiteralSegments strips placeholders and splits segments', () => {
  assert.deepEqual(
    templateLiteralSegments(
      '${root}/${getMode({ a: 1 })}/build/dev/${arch}/out/Final',
    ),
    ['build', 'dev', 'out', 'Final'],
  )
  assert.deepEqual(templateLiteralSegments('/${x}//a/b/'), ['a', 'b'])
})

test('extractPathCalls captures nested calls, strings, escapes, and skips unbalanced calls', () => {
  const src = [
    "const a = path.join(getDir(child(x)), 'a(b)', \"c\\\"d\", `e\\)f`, 'Final')",
    "const b = path.resolve (root, 'out')",
    "const broken = path.join('unclosed'",
  ].join('\n')

  const calls = extractPathCalls(src)
  assert.equal(calls.length, 2)
  assert.equal(
    calls[0]?.args,
    "getDir(child(x)), 'a(b)', \"c\\\"d\", `e\\)f`, 'Final'",
  )
  assert.equal(calls[1]?.args, "root, 'out'")
})

test('extractStringLiterals returns single and double quoted string bodies', () => {
  assert.deepEqual(
    extractStringLiterals(
      `root, 'build', "Final", 'a\\'b', "c\\"d", \`ignored\``,
    ),
    ['build', 'Final', "a\\'b", 'c\\"d'],
  )
})

test('indexSourceLines and lineNumberAtOffset map byte offsets via binary search', () => {
  const content = 'line1\nline2\r\nline3\nline4'
  const idx = indexSourceLines(content)
  assert.deepEqual(idx.lines, ['line1', 'line2', 'line3', 'line4'])
  assert.deepEqual(idx.lineOffsets, [0, 6, 13, 19])

  assert.equal(lineNumberAtOffset(idx.lineOffsets, 0), 1)
  assert.equal(lineNumberAtOffset(idx.lineOffsets, 5), 1)
  assert.equal(lineNumberAtOffset(idx.lineOffsets, 6), 2)
  assert.equal(lineNumberAtOffset(idx.lineOffsets, 12), 2)
  assert.equal(lineNumberAtOffset(idx.lineOffsets, 13), 3)
  assert.equal(lineNumberAtOffset(idx.lineOffsets, 22), 4)
})

test('pathCallTriggersRuleA, crossPackageSiblingOf, and templateSegmentsTriggerRuleA evaluate rules accurately', () => {
  assert.equal(pathCallTriggersRuleA(['Downloaded', 'Final']), false)
  assert.equal(pathCallTriggersRuleA(['downloaded', 'Final']), true)
  assert.equal(pathCallTriggersRuleA(['build', 'dev', 'Final']), true)
  assert.equal(pathCallTriggersRuleA(['build', 'Final']), false)

  assert.equal(crossPackageSiblingOf(['..', 'cli', 'src']), undefined)
  assert.equal(
    crossPackageSiblingOf(['..', 'foo', 'cli', 'build', 'Final']),
    undefined,
  )
  assert.equal(crossPackageSiblingOf(['..', 'cli', 'build', 'Final']), 'cli')
  assert.equal(
    crossPackageSiblingOf(['..', 'binpress', 'Stripped']),
    'binpress',
  )

  assert.equal(templateSegmentsTriggerRuleA(['build', 'out', 'Final']), true)
  assert.equal(
    templateSegmentsTriggerRuleA(['downloaded', 'Final', 'out']),
    true,
  )
  assert.equal(templateSegmentsTriggerRuleA(['build', 'Final', 'prod']), true)
  assert.equal(templateSegmentsTriggerRuleA(['build', 'Final']), false)
})

test('scanPathCallSites and scanTemplateLiteralSites report Rule A and Rule B findings', t => {
  t.after(() => clearFindings())
  clearFindings()

  const content = [
    "const ok = path.join(root, 'src', 'index.mts')",
    "const ruleA = path.join(root, 'downloaded', 'Final')",
    "const ruleAB = path.join(root, '..', 'cli', 'build', 'dev', 'Final')",
    'const noSlash = `Final`',
    'const nonPathTmpl = `foo/bar/baz`',
    'const ruleATmpl = `${root}/build/${arch}/out/Final`',
  ].join('\n')

  const idx = indexSourceLines(content)
  scanPathCallSites('packages/app/src/a.mts', content, idx)
  scanTemplateLiteralSites('packages/app/src/a.mts', content, idx)

  const findings = getFindings()
  assert.equal(findings.length, 4)
  assert.deepEqual(
    findings.map(f => ({ rule: f.rule, line: f.line })),
    [
      { rule: 'A', line: 2 },
      { rule: 'A', line: 3 },
      { rule: 'B', line: 3 },
      { rule: 'A', line: 6 },
    ],
  )
})

test('scanCodeFile reads file from disk and ignores missing files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-code-'))
  t.after(() => {
    clearFindings()
    rmSync(dir, { recursive: true, force: true })
  })
  clearFindings()

  // Missing file does not throw or emit findings.
  scanCodeFile(dir, 'does-not-exist.mts')
  assert.equal(getFindings().length, 0)

  const rel = 'packages/app/src/example.mts'
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  writeFileSync(
    path.join(dir, rel),
    [
      "const p = path.join(root, 'build', 'prod', 'Final')",
      'const t = `${root}/build/dev/${arch}/out/Stripped`',
    ].join('\n'),
    'utf8',
  )

  scanCodeFile(dir, rel)
  const findings = getFindings()
  assert.equal(findings.length, 2)
  assert.equal(findings[0]?.rule, 'A')
  assert.equal(findings[1]?.rule, 'A')
})
