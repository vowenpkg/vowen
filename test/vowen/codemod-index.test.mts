import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  planFunctionIndex,
  standaloneFunctionSource,
  writeFunctionIndex,
} from '../../scripts/catalog/index-codemods.mjs'

const runtime = process.env.VOWEN_ROLLDOWN_MODULE
const parseAst = runtime
  ? (await import(new URL('./parse-ast-index.mjs', pathToFileURL(runtime))))
      .parseAst
  : undefined

test(
  'AST-generated functions keep complete local bindings and template/string values',
  { skip: !parseAst },
  async () => {
    const text =
      '\nexport function textOnly() {}\nimport pretend from "not-a-module"\nexport default pretend\n'
    const source = [
      "const face = '😀'",
      'const literal = `',
      'export function textOnly() {}',
      'import pretend from "not-a-module"',
      'export default pretend',
      '`',
      'const privateValue = 4',
      'function localHelper(value) { return value + privateValue }',
      'export const suffix = "!"',
      'export let total = 2',
      'export var calls = 0',
      'export class Box { constructor(value) { this.value = localHelper(value) } }',
      'export /* retained declaration comment */',
      'async function answer(value) { calls++; return [literal, face, new Box(value).value, suffix, total, calls] }',
    ].join('\n')
    const code = standaloneFunctionSource(source, parseAst)
    assert.ok(code)
    const answer = new Function(code + '\nreturn answer')()
    assert.deepEqual(await answer(3), [text, '😀', 7, '!', 2, 1])
    assert.deepEqual(await answer(5), [text, '😀', 9, '!', 2, 2])
  },
)

test(
  'wrapped exports and non-ASCII prefixes retain executable values',
  { skip: !parseAst },
  () => {
    const code = standaloneFunctionSource(
      "const prefix = '😀'; export\nfunction answer(value) { return prefix + value }",
      parseAst,
    )
    assert.ok(code)
    assert.equal(new Function(code + '\nreturn answer')()('ok'), '😀ok')
    const comment = standaloneFunctionSource(
      '/*\nimport fake from "unused"\nexport default fake\n*/\nexport function answer() { return 7 }',
      parseAst,
    )
    assert.ok(comment)
    assert.equal(new Function(comment + '\nreturn answer')()(), 7)
  },
)

test(
  'actual imports, export lists, reexports, defaults, and non-function modules are declined',
  { skip: !parseAst },
  () => {
    const rejected = [
      '  import value from "elsewhere"; export function answer() { return value }',
      'import\n{ value } from "elsewhere"; export function answer() { return value }',
      'export async function answer() { return import("elsewhere") }',
      'export function answer() { return 1 }; export { answer as alias }',
      'export { value } from "elsewhere"; export function answer() { return 1 }',
      'export * from "elsewhere"; export function answer() { return 1 }',
      'export default function answer() { return 1 }',
      'export default 1; export function answer() { return 1 }',
      'export const answer = () => 1',
      'const text = "export function imaginary() {}"',
      '/*\nexport function imaginary() {}\n*/',
      'export function broken(',
    ]
    for (const source of rejected) {
      assert.equal(standaloneFunctionSource(source, parseAst), null)
    }
  },
)

test(
  'index writes preserve manual snippets and unmapped existing artifacts',
  { skip: !parseAst },
  t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-codemod-index-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const library = path.join(root, 'utilities')
    const output = path.join(root, 'codemods/functions')
    mkdirSync(library)
    mkdirSync(output, { recursive: true })
    writeFileSync(
      path.join(library, 'value.mjs'),
      'const local = 3; export function value(input) { return local + input }',
    )
    writeFileSync(
      path.join(library, 'blocked.mjs'),
      'import x from "elsewhere"; export function blocked() { return x }',
    )
    for (const file of ['array-unique', 'array-chunk']) {
      writeFileSync(
        path.join(library, file + '.mjs'),
        'export function overwrite() { return false }',
      )
      writeFileSync(
        path.join(output, file + '.js'),
        `function manual() { return ${JSON.stringify(file)} }`,
      )
    }
    const retained = {
      'unknown.js': 'function unknown() { return "owned" }',
      'blocked.js': 'function previous() { return "retained" }',
      'notes.txt': 'keep this artifact',
    }
    for (const [file, bytes] of Object.entries(retained)) {
      writeFileSync(path.join(output, file), bytes)
    }
    const plan = planFunctionIndex(root, parseAst)
    assert.deepEqual(plan.protectedFiles.toSorted(), [
      'array-chunk.js',
      'array-unique.js',
    ])
    assert.deepEqual(
      plan.entries.map(entry => [entry.relative, entry.status]),
      [['value.js', 'created']],
    )
    writeFunctionIndex(plan)
    assert.equal(
      new Function(
        readFileSync(path.join(output, 'value.js'), 'utf8') + '\nreturn value',
      )()(4),
      7,
    )
    for (const file of ['array-unique', 'array-chunk']) {
      assert.equal(
        new Function(
          readFileSync(path.join(output, file + '.js'), 'utf8') +
            '\nreturn manual',
        )()(),
        file,
      )
    }
    for (const [file, bytes] of Object.entries(retained)) {
      assert.equal(readFileSync(path.join(output, file), 'utf8'), bytes)
    }
    const repeat = planFunctionIndex(root, parseAst)
    assert.deepEqual(
      repeat.entries.map(entry => entry.status),
      ['unchanged'],
    )
  },
)
