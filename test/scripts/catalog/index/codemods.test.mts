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
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'
import {
  planFunctionIndex,
  runIndexCommand,
  runFunctionIndex,
  functionIndexSummary,
  standaloneFunctionSource,
  writeFunctionIndex,
} from '../../../../scripts/catalog/index/codemods.mts'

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
  'standalone indexing rejects parser positions that do not point at exports',
  { skip: !parseAst },
  () => {
    assert.throws(
      () =>
        standaloneFunctionSource(
          'export function answer() { return 1 }',
          source => {
            const ast = parseAst(source)
            ast.body[0].start += 1
            return ast
          },
        ),
      /Parser returned an invalid export position/,
    )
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
    writeFunctionIndex(repeat)
    writeFileSync(path.join(output, 'value.js'), 'function oldValue() {}')
    const update = planFunctionIndex(root, parseAst)
    assert.deepEqual(
      update.entries.map(entry => entry.status),
      ['updated'],
    )
    writeFunctionIndex(update)
    assert.match(
      readFileSync(path.join(output, 'value.js'), 'utf8'),
      /function value/,
    )

    const empty = mkdtempSync(path.join(os.tmpdir(), 'vowen-codemod-empty-'))
    t.after(() => rmSync(empty, { recursive: true, force: true }))
    assert.deepEqual(planFunctionIndex(empty, parseAst), {
      entries: [],
      protectedFiles: [],
      retainedFiles: [],
    })
  },
)

test('index command reports a missing parser runtime before writing artifacts', () => {
  const script = fileURLToPath(
    new URL('../../../../scripts/catalog/index/codemods.mts', import.meta.url),
  )
  const env = { ...process.env }
  delete env.VOWEN_ROLLDOWN_MODULE
  const result = spawnSync(process.execPath, [script], {
    cwd: path.dirname(script),
    encoding: 'utf8',
    env,
  })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Set VOWEN_ROLLDOWN_MODULE/)
})

test(
  'index command builds and summarizes an isolated function catalog',
  { skip: !runtime },
  async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-codemod-command-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(path.join(root, 'utilities'), { recursive: true })
    writeFileSync(
      path.join(root, 'utilities/value.mjs'),
      'export function value(input) { return input + 1 }\n',
    )
    const summaries: string[] = []
    const plan = await runIndexCommand(root, runtime!, value =>
      summaries.push(value),
    )
    assert.deepEqual(
      plan.entries.map(entry => entry.status),
      ['created'],
    )
    assert.match(summaries[0], /Indexed 1 standalone function modules/)
    assert.equal(
      functionIndexSummary({
        entries: plan.entries,
        retainedFiles: ['old.js'],
      }),
      'Indexed 1 standalone function modules; retained 1 existing files, including manually adapted snippets.',
    )
    assert.match(
      readFileSync(path.join(root, 'codemods/functions/value.js'), 'utf8'),
      /function value/,
    )
  },
)

test(
  'runFunctionIndex loads the parser and writes its planned outputs',
  { skip: !runtime },
  async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-codemod-run-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(path.join(root, 'utilities/nested'), { recursive: true })
    writeFileSync(
      path.join(root, 'utilities/nested/value.mjs'),
      'export function value() { return 42 }\n',
    )
    const plan = await runFunctionIndex(root, runtime!)
    assert.deepEqual(
      plan.entries.map(entry => entry.status),
      ['created'],
    )
    assert.equal(
      readFileSync(
        path.join(root, 'codemods/functions/nested/value.js'),
        'utf8',
      ),
      'function value() { return 42 }\n',
    )
  },
)

test('index command requires an installed parser runtime', async () => {
  await assert.rejects(
    runIndexCommand('/tmp/vowen-codemod-index', ''),
    /Set VOWEN_ROLLDOWN_MODULE/,
  )
})
