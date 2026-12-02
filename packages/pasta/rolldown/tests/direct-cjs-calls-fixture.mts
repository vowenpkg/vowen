import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)

export async function bundleCjs(
  entryCode,
  modules,
  plugins = [],
  generateOptions = {},
) {
  const source = process.env.VOWEN_ROLLDOWN_MODULE
  const { rolldown } = require(source || 'rolldown')
  const warnings = []
  const bundle = await rolldown({
    input: 'fixture:entry',
    onwarn(warning) {
      warnings.push(warning)
    },
    plugins: [
      {
        name: 'fixture',
        resolveId: id =>
          id === 'fixture:entry' || Object.hasOwn(modules, id) ? id : null,
        load: id =>
          id === 'fixture:entry' ? entryCode : (modules[id] ?? null),
      },
      ...plugins,
    ],
  })
  try {
    const result = await bundle.generate({
      charset: 'ascii',
      comments: { annotation: true, jsdoc: false, legal: true },
      format: 'esm',
      ...generateOptions,
    })
    return {
      chunk: result.output.find(item => item.type === 'chunk'),
      warnings,
    }
  } finally {
    await bundle.close()
  }
}

export async function execEsm(code) {
  return import(
    'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  )
}

export function loadRolldown() {
  const source = process.env.VOWEN_ROLLDOWN_MODULE
  return require(source || 'rolldown')
}

export function renderWithParse(plugin, code, options = {}) {
  const source = process.env.VOWEN_ROLLDOWN_MODULE
  const { parseAst } = require(
    source
      ? path.join(path.dirname(source), 'parse-ast-index.mjs')
      : 'rolldown/parseAst',
  )
  return plugin.renderChunk.call(
    { parse: input => parseAst(input) },
    code,
    {},
    options,
  )
}
