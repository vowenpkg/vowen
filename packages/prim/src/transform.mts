import { realpathSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import path from 'node:path'
import { parse } from './acorn-wasm.mts'
import { rewriteFile } from './codemod.mts'
import { walkAst } from './source-text.mts'
import { parseExports, surfaceFiles } from './surface.mts'

export interface PrimordialsTransformOptions {
  /**
   * Select exact module IDs explicitly; no files are selected by default.
   */
  include: (id: string) => boolean
  /**
   * A copied local primordial file or directory. Imports point to its leaves.
   */
  surface: string
}

export interface PrimordialsTransformResult {
  code: string
  /**
   * No source map is generated for the rewritten offsets.
   */
  map: null
  rewrites: number
  skipped: number
}

function relativeSpecifier(file: string, target: string): string {
  const relative = path
    .relative(path.dirname(file), target)
    .split(path.sep)
    .join('/')
  return relative.startsWith('./') || relative.startsWith('../')
    ? relative
    : './' + relative
}

function preparedTransform(options: PrimordialsTransformOptions) {
  if (typeof options?.include !== 'function') {
    throw new TypeError(
      'Primordial transforms require an explicit include(id) function.',
    )
  }
  if (typeof options.surface !== 'string' || options.surface.length === 0) {
    throw new TypeError(
      'Primordial transforms require a copied local surface path.',
    )
  }
  const surface = path.resolve(options.surface)
  const leaves = surfaceFiles(surface)
  const surfacePaths = new Set(
    leaves.flatMap(file => [path.resolve(file), realpathSync(file)]),
  )
  const { exports: exported, nullable, exportToLeaf } = parseExports(surface)
  const leafPaths = new Map(leaves.map(file => [path.basename(file), file]))

  return async function transform(
    source: string,
    id: string,
  ): Promise<PrimordialsTransformResult | null> {
    // Virtual modules, loader queries, and non-source inputs need their own adapter.
    if (
      id.includes('\0') ||
      id.includes('?') ||
      id.includes('#') ||
      !options.include(id)
    ) {
      return null
    }
    const extension = path.extname(id)
    if (!['.js', '.mjs', '.ts', '.mts'].includes(extension)) {
      return null
    }
    const file = path.resolve(id)
    let physicalFile = file
    try {
      physicalFile = realpathSync(file)
    } catch {
      /* Build tools may provide in-memory files. */
    }
    if (surfacePaths.has(file) || surfacePaths.has(physicalFile)) {
      return null
    }

    // A primordial binding already present anywhere in a module could capture
    // a rewritten reference. Decline that module instead of changing its scope.
    let collision = false
    try {
      const parsedSource = ['.ts', '.mts'].includes(extension)
        ? stripTypeScriptTypes(source, { mode: 'strip' })
        : source
      walkAst(
        parse(parsedSource, {
          ecmaVersion: 'latest',
          sourceType: 'module',
          allowHashBang: true,
        }),
        node => {
          if (node.type === 'Identifier' && exported.has(node.name)) {
            collision = true
          }
        },
      )
    } catch {
      return null
    }
    if (collision) {
      return null
    }

    const result = await rewriteFile({
      absPath: file,
      source,
      aiDisambiguate: false,
      apply: false,
      exported,
      nullable,
      includeGuessed: false,
      relPath: id,
      targetRoot: path.dirname(file),
      importStyle: {
        kind: 'esm',
        splitByLeaf: {
          exportToLeaf,
          leafSpecifier: (absFile, leaf) =>
            relativeSpecifier(absFile, leafPaths.get(leaf)!),
        },
      },
    })
    if (result.newSource === undefined) {
      return null
    }
    // Reject malformed output before a build tool can consume it.
    const output = ['.ts', '.mts'].includes(extension)
      ? stripTypeScriptTypes(result.newSource, { mode: 'strip' })
      : result.newSource
    parse(output, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowHashBang: true,
    })
    return {
      code: result.newSource,
      map: null,
      rewrites: result.rewrites,
      skipped: result.skipped,
    }
  }
}

/**
 * Rewrite in-memory ESM JavaScript/TypeScript without writes or AI. JSX and CJS
 * are declined.
 */
export async function transformPrimordials(
  source: string,
  id: string,
  options: PrimordialsTransformOptions,
): Promise<PrimordialsTransformResult | null> {
  return preparedTransform(options)(source, id)
}

/**
 * Rolldown-compatible adapter; cache the copied surface for this build.
 */
export function primordialTransform(options: PrimordialsTransformOptions) {
  const transform = preparedTransform(options)
  return {
    name: 'vowen-primordials',
    async transform(source: string, id: string) {
      const result = await transform(source, id)
      return result ? { code: result.code, map: null } : null
    },
  }
}
