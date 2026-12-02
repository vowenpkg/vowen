import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FORBIDDEN_LOGGER_CALLS,
  findLoggerDecoration,
  findLoggerLeaks,
} from '../../../../../../template/base/universal/.git-hooks/_shared/logger-leaks.mts'

test('findLoggerLeaks flags direct console and stdio writes while ignoring strings and comments', () => {
  assert.equal(FORBIDDEN_LOGGER_CALLS.length, 7)

  const source = [
    '// console.log("ignored in comment")',
    'const text = "console.error(\'ignored in string\')"',
    'const obj = { log: (x: string) => x }',
    'obj.log("ok")',
    'console.debug("dbg")',
    'console.error("err")',
    'console.info("inf")',
    'console.log("log")',
    'console.warn("wrn")',
    'process.stderr.write("se")',
    'process.stdout.write("so")',
  ].join('\n')

  const leaks = findLoggerLeaks(source)
  assert.deepEqual(
    leaks.map(leak => ({
      line: leak.line,
      fullCall: leak.fullCall,
      replacement: leak.replacement,
    })),
    [
      { line: 5, fullCall: 'console.debug', replacement: 'logger.debug' },
      { line: 6, fullCall: 'console.error', replacement: 'logger.error' },
      { line: 7, fullCall: 'console.info', replacement: 'logger.info' },
      { line: 8, fullCall: 'console.log', replacement: 'logger.info' },
      { line: 9, fullCall: 'console.warn', replacement: 'logger.warn' },
      {
        line: 10,
        fullCall: 'process.stderr.write',
        replacement: 'logger.error',
      },
      {
        line: 11,
        fullCall: 'process.stdout.write',
        replacement: 'logger.info',
      },
    ],
  )
  assert.equal(leaks[0]?.text, 'console.debug("dbg")')
})

test('findLoggerDecoration detects glyph, bullet, and indent prefixes sorted by line', () => {
  const source = [
    'logger.warn("⚠ warning")',
    'logger.info()',
    'logger.info("")',
    'logger.info(123)',
    'logger.info("plain message")',
    'logger.info(" single space")',
    'logger.group("⚠ group ignored")',
    'logger.error(`  ✗ ${detail}`)',
    'logger.info("• bullet item")',
    'logger.substep("  ◦ nested bullet")',
    'logger.log("  indented line")',
    'logger.step("\\ttabbed line")',
  ].join('\n')

  const findings = findLoggerDecoration(source)
  assert.deepEqual(
    findings.map(item => ({
      line: item.line,
      method: item.method,
      kind: item.kind,
      glyph: item.glyph,
      ownerMethod: item.ownerMethod,
    })),
    [
      {
        line: 1,
        method: 'warn',
        kind: 'glyph',
        glyph: '⚠',
        ownerMethod: 'warn',
      },
      {
        line: 8,
        method: 'error',
        kind: 'glyph',
        glyph: '✗',
        ownerMethod: 'fail',
      },
      {
        line: 9,
        method: 'info',
        kind: 'bullet',
        glyph: undefined,
        ownerMethod: undefined,
      },
      {
        line: 10,
        method: 'substep',
        kind: 'bullet',
        glyph: undefined,
        ownerMethod: undefined,
      },
      {
        line: 11,
        method: 'log',
        kind: 'indent',
        glyph: undefined,
        ownerMethod: undefined,
      },
      {
        line: 12,
        method: 'step',
        kind: 'indent',
        glyph: undefined,
        ownerMethod: undefined,
      },
    ],
  )
})
