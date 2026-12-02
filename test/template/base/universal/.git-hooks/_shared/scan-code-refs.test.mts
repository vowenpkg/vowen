import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  scanCrossRepoPaths,
  scanLoggerLeaks,
  suggestLoggerReplacement,
} from '../../../../../../template/base/universal/.git-hooks/_shared/scan-code-refs.mts'

test('suggestLoggerReplacement rewrites console and stdio calls', () => {
  assert.equal(
    suggestLoggerReplacement('process.stderr.write("err")'),
    'logger.error("err")',
  )
  assert.equal(
    suggestLoggerReplacement('process.stdout.write ("out")'),
    'logger.info("out")',
  )
  assert.equal(suggestLoggerReplacement('console.error(x)'), 'logger.error(x)')
  assert.equal(suggestLoggerReplacement('console.warn(x)'), 'logger.warn(x)')
  assert.equal(suggestLoggerReplacement('console.info(x)'), 'logger.info(x)')
  assert.equal(suggestLoggerReplacement('console.debug(x)'), 'logger.debug(x)')
  assert.equal(suggestLoggerReplacement('console.log(x)'), 'logger.info(x)')
})

test('scanLoggerLeaks finds, deduplicates, suppresses, and sorts leaks by line', () => {
  const source = [
    'console.log("first"); console.error("same line")',
    '// oxlint-disable-next-line vowen/no-console-prefer-logger',
    'console.warn("suppressed console")',
    '// oxlint-disable-next-line vowen/no-direct-stream-write',
    'process.stdout.write("suppressed stdio")',
    'const text = "console.log in string is fine"',
    'console.debug("second")',
    'process.stderr.write("third")',
  ].join('\n')

  const hits = scanLoggerLeaks(source)
  assert.deepEqual(
    hits.map(hit => ({
      lineNumber: hit.lineNumber,
      line: hit.line,
      suggested: hit.suggested,
    })),
    [
      {
        lineNumber: 1,
        line: 'console.log("first"); console.error("same line")',
        suggested: 'logger.info("first"); logger.error("same line")',
      },
      {
        lineNumber: 7,
        line: 'console.debug("second")',
        suggested: 'logger.debug("second")',
      },
      {
        lineNumber: 8,
        line: 'process.stderr.write("third")',
        suggested: 'logger.error("third")',
      },
    ],
  )
})

test('scanCrossRepoPaths detects escaping paths with null-proto hit records', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-scan-refs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const repo = path.join(dir, 'repo')
  const src = path.join(repo, 'src')
  mkdirSync(path.join(repo, '.git'), { recursive: true })
  mkdirSync(src, { recursive: true })
  const filePath = path.join(src, 'index.mts')
  writeFileSync(filePath, '')

  const hits = scanCrossRepoPaths(
    [
      'import { local } from "./local.mjs"',
      'import { escape } from "../../../other-repo/file.mjs"',
    ].join('\n'),
    filePath,
  )
  assert.equal(hits.length, 1)
  assert.equal(Object.getPrototypeOf(hits[0]), null)
  assert.equal(hits[0]!.lineNumber, 2)
  assert.equal(
    hits[0]!.line,
    'import { escape } from "../../../other-repo/file.mjs"',
  )
  assert.equal(hits[0]!.suggested, '')

  assert.deepEqual(
    scanCrossRepoPaths('import { ok } from "./ok.mjs"\n', filePath),
    [],
  )
})
