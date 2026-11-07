import { writeFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import type { Plugin } from 'rolldown'
import type { ESTree } from 'rolldown/utils'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { REPO_ROOT } from '../../../paths.mts'

function nativeDependencyBindingsPlugin(): Plugin {
  return {
    name: 'keel-native-dependency-bindings',
    async transform(code, id) {
      // Match dependency JavaScript, including ESM and CommonJS extensions.
      if (
        !/\.(?:c|m)?js$/u.test(id) ||
        !normalizePath(id).includes('/node_modules/')
      ) {
        return undefined
      }
      const { minifySync } = await import('rolldown/utils')
      const result = minifySync(id, code, {
        compress: false,
        mangle: {
          toplevel: true,
          keepNames: true,
          reserved: ['exports', 'module'],
        },
        codegen: { removeWhitespace: false },
      })
      if (result.errors.length) {
        throw new Error('Browser dependency binding normalization failed.')
      }
      return result.code
    },
  }
}

function nativeBuiltinPlugin(): Plugin {
  return {
    name: 'keel-native-builtin',
    transform: transformNativeBuiltinImports,
  }
}

function nativeImportSpecifier(source: ESTree.Expression): string | undefined {
  if (source.type === 'Literal' && typeof source.value === 'string') {
    return source.value
  }
  if (
    source.type === 'TemplateLiteral' &&
    source.expressions.length === 0 &&
    source.quasis.length === 1
  ) {
    return source.quasis[0]!.value.cooked ?? undefined
  }
  return undefined
}

async function transformNativeBuiltinImports(
  code: string,
  id: string,
): Promise<string | undefined> {
  if (!code.includes('import')) {
    return undefined
  }
  const { parseSync, Visitor } = await import('rolldown/utils')
  const parsed = parseSync(id, code)
  const replacements: Array<{
    start: number
    end: number
    binding: string
  }> = []
  const imports = new Map<string, string>()
  new Visitor({
    ImportExpression(node) {
      const source = nativeImportSpecifier(node.source)
      if (source === undefined || !isBuiltin(source) || node.options) {
        return
      }
      let binding = imports.get(source)
      if (!binding) {
        let index = imports.size
        do {
          binding = 'keelNativeBuiltin' + index++
        } while (
          code.includes(binding) ||
          [...imports.values()].includes(binding)
        )
        imports.set(source, binding)
      }
      replacements.push({ start: node.start, end: node.end, binding })
    },
  }).visit(parsed.program)
  if (!replacements.length) {
    return undefined
  }
  let transformed = code
  const sorted = replacements.toSorted(
    (left, right) => right.start - left.start,
  )
  for (let index = 0, { length } = sorted; index < length; index += 1) {
    const replacement = sorted[index]!
    transformed =
      transformed.slice(0, replacement.start) +
      `(async () => { await 0; return ${replacement.binding} })()` +
      transformed.slice(replacement.end)
  }
  const declarations = [...imports]
    .map(
      ([source, binding]) =>
        `import * as ${binding} from ${JSON.stringify(source)};\n`,
    )
    .join('')
  const insertion = transformed.startsWith('#!')
    ? transformed.indexOf('\n') + 1
    : 0
  return (
    transformed.slice(0, insertion) +
    declarations +
    transformed.slice(insertion)
  )
}

async function nativeImportErrors(
  code: string,
  filename: string,
): Promise<string[]> {
  const { parseSync, Visitor } = await import('rolldown/utils')
  const parsed = parseSync(filename, code)
  const errors = parsed.errors.length
    ? [`${parsed.errors.length} parse errors`]
    : []
  new Visitor({
    ImportExpression(node) {
      const source = nativeImportSpecifier(node.source)
      if (
        source === undefined ||
        (source !== filename && source !== './' + filename)
      ) {
        errors.push(`unexpected ${node.source.type} import at ${node.start}`)
      }
    },
  }).visit(parsed.program)
  return errors
}

export async function buildBrowserBridgeRuntimeBundle(
  input: string,
  output: string,
): Promise<void> {
  const { rolldown } = await import('rolldown')
  const bundle = await rolldown({
    experimental: { attachDebugInfo: 'none' },
    input,
    platform: 'node',
    tsconfig: false,
    treeshake: true,
    plugins: [nativeDependencyBindingsPlugin(), nativeBuiltinPlugin()],
  })
  try {
    const filename = path.basename(output)
    const generated = await bundle.generate({
      codeSplitting: false,
      entryFileNames: filename,
      format: 'esm',
      // Setup runtimes ship without maps; the .mts sources remain readable.
      // oxlint-disable-next-line keel/no-minified-bundler-output -- Setup.
      minify: true,
      sourcemap: false,
    })
    const chunks = generated.output.filter(item => item.type === 'chunk')
    const chunk = chunks[0]!
    const code = chunk
      ? ((await transformNativeBuiltinImports(chunk.code, filename)) ??
        chunk.code)
      : ''
    const dynamicImports = chunks.flatMap(item => item.dynamicImports)
    const unexpectedDynamicImports = dynamicImports.filter(
      target => target !== filename && !isBuiltin(target),
    )
    const importErrors = await nativeImportErrors(code, filename)
    if (
      generated.output.length !== 1 ||
      chunks.length !== 1 ||
      unexpectedDynamicImports.length > 0 ||
      code.includes(REPO_ROOT) ||
      importErrors.length > 0
    ) {
      const includesCheckout = chunks.some(item =>
        item.code.includes(REPO_ROOT),
      )
      throw new Error(
        `Browser bridge local bundle is invalid. Where: native host staging. Saw: ${generated.output.length} outputs, ${chunks.length} chunks, dynamic imports ${dynamicImports.join(',') || 'none'}, checkout path ${includesCheckout ? 'present' : 'absent'}, import errors ${importErrors.join('; ') || 'none'}; wanted one relocatable module. Fix: remove dynamic imports or source paths and retry.`,
      )
    }
    await writeFile(output, code, { mode: 0o600 })
  } finally {
    await bundle.close()
  }
}
