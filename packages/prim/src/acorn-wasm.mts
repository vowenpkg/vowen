/**
 * @file Typed accessor for `@ultrathink/acorn.rs.wasm`, the WASM acorn build
 *   prim parses with. The package ships no type declarations, so this is the
 *   single place that names the members prim uses — importing it directly
 *   makes every consumer an implicit `any`. The parser is CJS-only and loads
 *   its `.wasm` payload at require time, so it is reached through
 *   `createRequire` rather than a static ESM import. The AST it returns has no
 *   stable published shape, so `parse` returns `unknown` and each reader
 *   narrows the fields it needs.
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The package name, used when running from source in the repo.
export const ACORN_WASM_PACKAGE = '@ultrathink/acorn.rs.wasm'

// What the Prim bundle build copies beside its standalone output.
export const ACORN_WASM_SIBLING_FILE = 'acorn-wasm.cjs'

/**
 * Parser options, e.g. `{ ecmaVersion: 'latest', sourceType: 'module' }`. The
 * parser accepts more keys than any one caller sets, so this stays open.
 */
export type AcornWasmOptions = Readonly<Record<string, unknown>>

/**
 * Visitor table the walk dispatches on, keyed by AST node type. Node shapes
 * differ per caller, so each caller types its own visitor parameters.
 */
export type AcornWasmVisitors = Readonly<Record<string, unknown>>

/**
 * The parser members prim uses.
 */
export interface AcornWasm {
  parse: (source: string, options: AcornWasmOptions) => unknown
  walk: (
    source: string,
    visitors: AcornWasmVisitors,
    options: AcornWasmOptions,
  ) => void
}

/**
 * What to require the parser from, given the URL of the module doing the
 * requiring.
 *
 * The Vowen source checkout resolves the npm development dependency. The
 * standalone consumer bundle resolves a generated parser sibling, so it has
 * no runtime package-install requirement.
 */
export function acornWasmSpecifier(moduleUrl: string): string {
  const directory = path.dirname(fileURLToPath(moduleUrl))
  for (const candidate of [
    path.join(directory, ACORN_WASM_SIBLING_FILE),
    path.join(path.dirname(directory), ACORN_WASM_SIBLING_FILE),
  ]) {
    if (existsSync(candidate)) return candidate
  }
  return ACORN_WASM_PACKAGE
}

const acornWasm = createRequire(import.meta.url)(
  acornWasmSpecifier(import.meta.url),
) as AcornWasm

export const { parse, walk } = acornWasm
