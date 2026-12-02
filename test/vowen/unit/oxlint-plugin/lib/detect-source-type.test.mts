import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  detectSourceType,
  scanTopLevelMarker,
} from '../../../../../.config/oxlint-plugin/lib/detect-source-type.mts'

describe('detect-source-type', () => {
  it('honors extension and packageType hints and fast-rejects empty/plain inputs', () => {
    assert.equal(detectSourceType('', { extension: '.cjs' }), 'cjs')
    assert.equal(detectSourceType('', { extension: '.CTS' }), 'cjs')
    assert.equal(detectSourceType('', { extension: '.mjs' }), 'esm')
    assert.equal(detectSourceType('', { extension: '.MTS' }), 'esm')
    assert.equal(detectSourceType('', { packageType: 'module' }), 'esm')
    assert.equal(detectSourceType('', { packageType: 'commonjs' }), 'cjs')
    assert.equal(detectSourceType('', { extension: '.js' }), 'unknown')
    assert.equal(detectSourceType('const x = 1 + 2'), 'unknown')
  })

  it('skips shebangs, comments, strings, templates, regexes, numbers, and nested blocks', () => {
    assert.equal(
      detectSourceType('#!/usr/bin/env node\nexport const x = 1'),
      'esm',
    )
    assert.equal(scanTopLevelMarker('#!require'), 'none')
    assert.equal(
      detectSourceType(
        '// export\n/* import */\nconst a = 4 / 2\nrequire("x")',
      ),
      'cjs',
    )
    assert.equal(detectSourceType('require("x") // trailing'), 'cjs')
    assert.equal(detectSourceType('require("x") /* unterminated'), 'cjs')

    // Quoted strings with odd/even backslashes and unterminated string.
    assert.equal(
      detectSourceType(
        String.raw`const s1 = "import \' \" \\" + 'export \\'
require('x')`,
      ),
      'cjs',
    )
    assert.equal(detectSourceType('const u = "import'), 'unknown')
    assert.equal(detectSourceType(String.raw`const u2 = "import\"`), 'unknown')

    // Template literals with interpolation, nested braces, quoted runs, and unterminated.
    assert.equal(
      detectSourceType(
        'const t = `\\` ${ { a: "hi\\"there" + \'import\' } } export`; require("x")',
      ),
      'cjs',
    )
    assert.equal(
      detectSourceType('const t2 = `unterminated ${"import'),
      'unknown',
    )
    assert.equal(
      detectSourceType('const t3 = `${"unterminated\n}`; require("x")'),
      'cjs',
    )

    // Regex literals at start, after operator, with character class, escaped slash, and newline.
    assert.equal(detectSourceType('/import/gi; require("x")'), 'cjs')
    assert.equal(
      detectSourceType('const r = /export[/]a\\/b/gi; require("x")'),
      'cjs',
    )
    assert.equal(detectSourceType('const r2 = /import\nrequire("x")'), 'cjs')

    // Numeric literals and stray closing bracket.
    assert.equal(
      detectSourceType('const n = 1_000.5e2 + 0xff; } require("x")'),
      'cjs',
    )

    // Nested depth hides markers inside functions/blocks.
    assert.equal(
      detectSourceType('function f() { require("x"); export default 1 }'),
      'unknown',
    )
  })

  it('classifies import/export/await, CJS markers, and remainder short-circuits', () => {
    assert.equal(detectSourceType('import'), 'esm')
    assert.equal(detectSourceType('import("mod")'), 'unknown')
    assert.equal(detectSourceType('import.meta.url'), 'esm')
    assert.equal(detectSourceType('import.metax'), 'unknown')
    assert.equal(detectSourceType('import.'), 'unknown')
    assert.equal(detectSourceType('import x from "y"'), 'esm')
    assert.equal(detectSourceType('await foo()'), 'esm')
    assert.equal(detectSourceType('export const x = 1'), 'esm')

    // CJS markers vs non-markers.
    assert.equal(detectSourceType('const x = require;'), 'unknown')
    assert.equal(detectSourceType('require("x")'), 'cjs')
    assert.equal(detectSourceType('module.exports = 1'), 'cjs')
    assert.equal(detectSourceType('module.foo = 1'), 'unknown')
    assert.equal(detectSourceType('const x = module'), 'unknown')
    assert.equal(detectSourceType('exports.foo = 1'), 'cjs')
    assert.equal(detectSourceType('obj.exports.foo = 1'), 'unknown')
    assert.equal(detectSourceType('const x = exports'), 'unknown')

    // Short-circuit and non-short-circuit remainder checks after CJS marker.
    assert.equal(detectSourceType('require("a"); const z = 1'), 'cjs')
    assert.equal(detectSourceType('require("a"); const z = module'), 'cjs')
    assert.equal(detectSourceType('require("a"); export const z = 1'), 'esm')
  })

  it('detects CJS wrapper-name bindings across declaration forms', () => {
    // Simple and multi-declarator wrapper bindings.
    assert.equal(detectSourceType('const module = 1'), 'esm')
    assert.equal(detectSourceType('let exports = 1'), 'esm')
    assert.equal(detectSourceType('var require = 1'), 'esm')
    assert.equal(detectSourceType('const __filename = "a"'), 'esm')
    assert.equal(detectSourceType('const __dirname = "a"'), 'esm')
    assert.equal(detectSourceType('const a = module, exports = 1'), 'esm')

    // Destructured key vs binding.
    assert.equal(
      detectSourceType('const { module: mod } = obj; require("x")'),
      'cjs',
    )
    assert.equal(detectSourceType('const { require } = obj'), 'esm')

    // ASI newline vs continuing newline vs leading newline + comments + literals in decl.
    assert.equal(detectSourceType('const a = 1\nrequire("x")'), 'cjs')
    assert.equal(detectSourceType('const a = 1,\nrequire = 1'), 'esm')
    assert.equal(detectSourceType('const\t\r\n/* c */ module = 1'), 'esm')
    assert.equal(
      detectSourceType('const a = "x", b = `y\\`z`, module = 1'),
      'esm',
    )
    assert.equal(detectSourceType('const a = `unterminated'), 'unknown')
    assert.equal(detectSourceType('const a = 1 + 2; require("x")'), 'cjs')
  })
})
