import {
  existsSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../catalog',
)
const manualSnippets = new Set(['array-chunk.js', 'array-unique.js'])

function containsImport(node) {
  if (!node || typeof node !== 'object') {
    return false
  }
  if (node.type === 'ImportDeclaration' || node.type === 'ImportExpression') {
    return true
  }
  return Object.values(node).some(value =>
    Array.isArray(value) ? value.some(containsImport) : containsImport(value),
  )
}

/**
 * Keep complete local bindings; remove only parsed named-declaration export
 * keywords.
 */
export function standaloneFunctionSource(source, parseAst) {
  let ast
  try {
    ast = parseAst(source)
  } catch {
    return null
  }
  if (containsImport(ast)) {
    return null
  }
  const exports = []
  let hasFunction = false
  for (const node of ast.body) {
    if (
      node.type === 'ExportDefaultDeclaration' ||
      node.type === 'ExportAllDeclaration'
    ) {
      return null
    }
    if (node.type !== 'ExportNamedDeclaration') {
      continue
    }
    if (node.source || !node.declaration) {
      return null
    }
    if (node.declaration.type === 'FunctionDeclaration') {
      hasFunction = true
    }
    exports.push(node.start)
  }
  if (!hasFunction) {
    return null
  }
  let output = source
  for (const start of exports.toSorted((a, b) => b - a)) {
    let end = start + 'export'.length
    if (source.slice(start, end) !== 'export') {
      throw new Error('Parser returned an invalid export position')
    }
    // Preserve ordinary declaration formatting without consuming comments or
    // newline-separated syntax. Every edit starts at a parsed export keyword.
    if (source[end] === ' ') {
      end += 1
    }
    output = output.slice(0, start) + output.slice(end)
  }
  return output
}

function walk(directory) {
  if (!existsSync(directory)) {
    return []
  }
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory()
      ? walk(path.join(directory, entry.name))
      : entry.isFile()
        ? [path.join(directory, entry.name)]
        : [],
  )
}

/**
 * Read-only plan; files outside its explicit generated targets are retained.
 */
export function planFunctionIndex(catalogRoot, parseAst) {
  const library = path.join(catalogRoot, 'utilities')
  const destination = path.join(catalogRoot, 'codemods/functions')
  const entries = [],
    protectedFiles = []
  for (const file of walk(library)
    .filter(candidate => candidate.endsWith('.mjs'))
    .toSorted()) {
    const relative =
      path.relative(library, file).slice(0, -'.mjs'.length) + '.js'
    const normalized = relative.split(path.sep).join('/')
    if (manualSnippets.has(normalized)) {
      protectedFiles.push(normalized)
      continue
    }
    const code = standaloneFunctionSource(readFileSync(file, 'utf8'), parseAst)
    if (code === null) {
      continue
    }
    const target = path.join(destination, relative)
    const before = existsSync(target) ? readFileSync(target, 'utf8') : null
    entries.push({
      source: file,
      target,
      relative: normalized,
      code,
      status:
        before === code ? 'unchanged' : before === null ? 'created' : 'updated',
    })
  }
  const targets = new Set(entries.map(entry => entry.target))
  const retainedFiles = walk(destination)
    .filter(file => !targets.has(file))
    .map(file => path.relative(destination, file).split(path.sep).join('/'))
    .toSorted()
  return { entries, protectedFiles, retainedFiles }
}

export function writeFunctionIndex(plan) {
  for (const entry of plan.entries) {
    if (entry.status === 'unchanged') {
      continue
    }
    mkdirSync(path.dirname(entry.target), { recursive: true })
    writeFileSync(entry.target, entry.code)
  }
}

export async function runFunctionIndex(catalogRoot, runtime) {
  const { parseAst } = await import(
    new URL('./parse-ast-index.mjs', pathToFileURL(runtime))
  )
  const plan = planFunctionIndex(catalogRoot, parseAst)
  writeFunctionIndex(plan)
  return plan
}

export function functionIndexSummary(plan) {
  return `Indexed ${plan.entries.length} standalone function modules; retained ${plan.retainedFiles.length} existing files, including manually adapted snippets.`
}

export async function runIndexCommand(
  catalogRoot,
  runtime,
  write = console.log,
) {
  if (!runtime) {
    throw new Error('Set VOWEN_ROLLDOWN_MODULE to the existing Rolldown entry')
  }
  const plan = await runFunctionIndex(catalogRoot, runtime)
  write(functionIndexSummary(plan))
  return plan
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await runIndexCommand(root, process.env.VOWEN_ROLLDOWN_MODULE)
}
