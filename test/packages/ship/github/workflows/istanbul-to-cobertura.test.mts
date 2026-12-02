import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  convertIstanbulToCobertura,
  coberturaXml,
  main,
  xmlEscape,
} from '../../../../../packages/ship/github/workflows/istanbul-to-cobertura.mts'

test('xmlEscape escapes XML attribute delimiters', () => {
  assert.equal(xmlEscape(`<&"'>`), '&lt;&amp;&quot;&apos;&gt;')
})

test('coberturaXml merges statement hits by line and reports sorted files', () => {
  const xml = coberturaXml(
    {
      'src/z.mts': {
        statementMap: { a: { start: { line: 4 } }, b: { start: { line: 2 } } },
        s: { a: 0, b: 2 },
      },
      'src/a&b.mts': {
        statementMap: { a: { start: { line: 1 } }, b: { start: { line: 1 } } },
        s: { a: 0, b: 1 },
      },
    },
    '/repo',
    'A & B',
  )
  assert.match(xml, /name="A &amp; B"/u)
  assert.ok(xml.indexOf('src/a&amp;b.mts') < xml.indexOf('src/z.mts'))
  assert.match(xml, /lines-covered="2" lines-valid="3"/u)
  assert.match(xml, /<line number="1" hits="1"\/>/u)
})

test('coberturaXml rejects source paths outside the repository', () => {
  assert.throws(
    () =>
      coberturaXml({ '../secret.mts': { statementMap: {}, s: {} } }, '/repo'),
    /escapes the repository/u,
  )
})

test('coberturaXml rejects an empty executable line set', () => {
  assert.throws(() => coberturaXml({}, '/repo'), /no executable lines/u)
})

test('convertIstanbulToCobertura writes the converted report', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-cobertura-'))
  try {
    const input = path.join(root, 'coverage-final.json')
    const output = path.join(root, 'nested', 'coverage.xml')
    writeFileSync(
      input,
      JSON.stringify({
        'src/main.mts': {
          path: 'src/main.mts',
          statementMap: { 0: { start: { line: 3 } } },
          s: { 0: 1 },
        },
      }),
    )
    assert.equal(convertIstanbulToCobertura(input, output, root), output)
    assert.match(readFileSync(output, 'utf8'), /filename="src\/main.mts"/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('main validates positional arguments', () => {
  assert.throws(() => main([]), /Usage:/u)
})
