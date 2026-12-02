import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import processModule from 'node:process'
import { convertSource } from '../../../scripts/catalog/convert-source.mts'

const runtime = process.env.VOWEN_ROLLDOWN_MODULE
if (!runtime) {
  throw new Error(
    'Set VOWEN_ROLLDOWN_MODULE to the existing Rolldown installation',
  )
}
const { parseAst } = await import(
  new URL('./parse-ast-index.mjs', pathToFileURL(runtime))
)

test('builtin conversion preserves require identity and literal values', async () => {
  const output = convertSource(
    "const __vowenBuiltin0 = 'kept'\n" +
      "export const literal = `require('node:fs')`\n" +
      "// require('node:missing') is only a comment\n" +
      "export const builtin = require('node:process')\n" +
      "export const builtinAgain = require('node:process')\n" +
      'export const binding = __vowenBuiltin0\n',
    parseAst,
    false,
  )
  const result = await import(
    'data:text/javascript;base64,' + Buffer.from(output).toString('base64')
  )
  assert.equal(result.builtin, processModule)
  assert.equal(result.builtinAgain, processModule)
  assert.equal(result.literal, "require('node:fs')")
  assert.equal(result.binding, 'kept')
})

test('conversion rejects locally bound, assigned, dynamic and nonbuiltin require', () => {
  for (const source of [
    "const { require } = custom; require('node:fs')",
    "function f({ loader: require }) { return require('node:fs') }",
    'function f([require]) { return 1 }',
    'function f(...require) { return 1 }',
    'function f(require = custom) { return require }',
    "import require from 'node:fs'",
    'class require {}',
    "try {} catch (require) { require('node:fs') }",
    "function require() {} require('node:fs')",
    "require = custom; require('node:fs')",
    'require(name)',
    "require('some-package')",
    "require('node:fs', 'node:path')",
    "import('node:fs')",
  ]) {
    assert.throws(() => convertSource(source, parseAst, false))
  }
})

test('typed source conversion strips annotations before replacing builtins', async () => {
  const output = convertSource(
    "export const typed: string = require('node:path').sep",
    parseAst,
  )
  const result = await import(
    'data:text/javascript;base64,' + Buffer.from(output).toString('base64')
  )
  assert.equal(typeof result.typed, 'string')
  assert.ok(result.typed.length > 0)
})

test('builtin conversion preserves sparse destructuring and array holes', () => {
  const output = convertSource(
    "const [,, value] = [, 1, require('node:fs')]\nexport { value }\n",
    parseAst,
    false,
  )

  assert.match(output, /const \[,, value\] = \[, 1,/)
  assert.match(output, /import __vowenBuiltin0 from "node:fs";/)
})
