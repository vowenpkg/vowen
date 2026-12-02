/**
 * @file Transparent per-worker virtual `node:fs` & `rolldown/utils` AST cache
 *   plus automatic per-check file-dependency tracer via Node's synchronous
 *   `module.registerHooks`. Intercepts named ESM imports across all check
 *   modules without modifying a single check script.
 */

import * as realFs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'

import { normalizePath } from '../paths/normalize.mts'

const WORKER_VFS_KEY = Symbol.for('vowen.check.workerVfs')
const VIRTUAL_FS_URL = new URL('./__vowen-virtual-fs__.mjs', import.meta.url)
  .href
const VIRTUAL_ROLLDOWN_URL = new URL(
  './__vowen-virtual-rolldown-utils__.mjs',
  import.meta.url,
).href

const MAX_CACHED_FILE_BYTES = 256 * 1024
const MAX_UTF8_CACHE_ENTRIES = 5000
const MAX_AST_CACHE_ENTRIES = 2000
const MAX_TRACKED_DEPS = 512
const MAX_TRACKED_DIRS = 256

// Matches valid JS identifier export names on `node:fs`.
const VALID_IDENT_RE = /^[A-Za-z_$][\w$]*$/

export interface WorkerVfsController {
  beginObservation: () => void
  endObservation: () => {
    readonly touchedFiles: readonly string[]
    readonly touchedDirs: readonly string[]
    readonly usedDirWalk: boolean
    readonly touchedExternal: boolean
  }
  invalidate: (changedRelPaths?: readonly string[] | undefined) => void
}

function isUtf8ReadOptions(options: unknown): boolean {
  if (options === 'utf8' || options === 'utf-8') {
    return true
  }
  if (options && typeof options === 'object') {
    const rec = options as { encoding?: unknown; flag?: unknown }
    return (
      (rec.encoding === 'utf8' || rec.encoding === 'utf-8') &&
      (rec.flag === undefined || rec.flag === 'r')
    )
  }
  return false
}

function toRepoRelative(root: string, filePath: unknown): string | undefined {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    return undefined
  }
  const abs = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(root, filePath)
  if (abs === root) {
    return '.'
  }
  const prefix = `${root}${path.sep}`
  if (!abs.startsWith(prefix)) {
    return undefined
  }
  return normalizePath(abs.slice(prefix.length))
}

function buildVirtualFsSource(): string {
  const wrapped = new Set(['readFileSync', 'existsSync', 'readdirSync'])
  const pass = Object.keys(realFs).filter(
    k =>
      k !== 'default' &&
      k !== '__esModule' &&
      !wrapped.has(k) &&
      VALID_IDENT_RE.test(k),
  )
  return [
    `import realFs, { ${pass.join(', ')} } from 'node:fs'`,
    `export { ${pass.join(', ')} }`,
    `const vfs = globalThis[Symbol.for('vowen.check.workerVfs')]`,
    `export const readFileSync = (...args) => vfs.readFileSync(realFs.readFileSync, ...args)`,
    `export const existsSync = (...args) => vfs.existsSync(realFs.existsSync, ...args)`,
    `export const readdirSync = (...args) => vfs.readdirSync(realFs.readdirSync, ...args)`,
    `export default { ...realFs, readFileSync, existsSync, readdirSync }`,
  ].join('\n')
}

function buildVirtualRolldownSource(): string {
  return [
    `import * as realUtils from 'rolldown/utils'`,
    `export * from 'rolldown/utils'`,
    `const vfs = globalThis[Symbol.for('vowen.check.workerVfs')]`,
    `export const parseSync = (...args) => vfs.parseSync(realUtils.parseSync, ...args)`,
  ].join('\n')
}

export function installWorkerVfs(repoRoot: string): WorkerVfsController {
  const root = path.resolve(repoRoot)
  const utf8Cache = new Map<string, string>()
  const existsCache = new Map<string, boolean>()
  const readdirCache = new Map<string, unknown>()
  const astCache = new Map<string, { source: string; result: unknown }>()

  let activeTouched: Set<string> | undefined
  let activeTouchedDirs: Set<string> | undefined
  let activeUsedDirWalk = false
  let activeTouchedExternal = false

  const isIgnoredPath = (rel: string): boolean =>
    rel.startsWith('.git/') ||
    rel === '.git' ||
    rel.startsWith('node_modules/') ||
    rel === 'node_modules' ||
    rel.startsWith('.cache/') ||
    rel === '.cache'

  const recordTouch = (rel: string | undefined, rawPath: unknown): void => {
    if (!activeTouched) {
      return
    }
    if (!rel) {
      if (typeof rawPath === 'string' && rawPath.length > 0) {
        activeTouchedExternal = true
      }
      return
    }
    if (rel === '.' || isIgnoredPath(rel)) {
      return
    }
    if (activeTouched.size >= MAX_TRACKED_DEPS) {
      activeUsedDirWalk = true
      return
    }
    activeTouched.add(rel)
  }

  const recordDirTouch = (rel: string | undefined): void => {
    if (!activeTouchedDirs || !rel || isIgnoredPath(rel)) {
      return
    }
    if (activeTouchedDirs.size >= MAX_TRACKED_DIRS) {
      activeUsedDirWalk = true
      return
    }
    activeTouchedDirs.add(rel)
  }

  const hooks = {
    readFileSync(
      realFn: typeof realFs.readFileSync,
      filePath: unknown,
      options?: unknown,
    ): unknown {
      const rel = toRepoRelative(root, filePath)
      recordTouch(rel, filePath)
      if (rel && isUtf8ReadOptions(options)) {
        const cached = utf8Cache.get(rel)
        if (cached !== undefined) {
          return cached
        }
        const text = realFn(
          filePath as realFs.PathOrFileDescriptor,
          options as BufferEncoding,
        ) as string
        if (
          typeof text === 'string' &&
          text.length <= MAX_CACHED_FILE_BYTES &&
          utf8Cache.size < MAX_UTF8_CACHE_ENTRIES
        ) {
          utf8Cache.set(rel, text)
        }
        return text
      }
      return options === undefined
        ? realFn(filePath as realFs.PathOrFileDescriptor)
        : realFn(
            filePath as realFs.PathOrFileDescriptor,
            options as BufferEncoding,
          )
    },

    existsSync(realFn: typeof realFs.existsSync, filePath: unknown): boolean {
      const rel = toRepoRelative(root, filePath)
      recordTouch(rel, filePath)
      if (rel) {
        const cached = existsCache.get(rel)
        if (cached !== undefined) {
          return cached
        }
        const value = realFn(filePath as realFs.PathLike)
        existsCache.set(rel, value)
        return value
      }
      return realFn(filePath as realFs.PathLike)
    },

    readdirSync(
      realFn: typeof realFs.readdirSync,
      dirPath: unknown,
      options?: unknown,
    ): unknown {
      const rel = toRepoRelative(root, dirPath)
      if (rel) {
        recordDirTouch(rel)
        const mode =
          options === undefined
            ? 'names'
            : typeof options === 'object' &&
                options !== null &&
                (options as { withFileTypes?: unknown }).withFileTypes ===
                  true &&
                Object.keys(options).length === 1
              ? 'dirents'
              : undefined
        if (mode) {
          const key = `${mode}\0${rel}`
          const cachedEntries = readdirCache.get(key) as unknown[] | undefined
          if (cachedEntries !== undefined) {
            return cachedEntries.slice()
          }
          const entries = (
            options === undefined
              ? realFn(dirPath as realFs.PathLike)
              : realFn(
                  dirPath as realFs.PathLike,
                  options as { withFileTypes: true },
                )
          ) as unknown[]
          readdirCache.set(key, entries)
          return entries.slice()
        }
      }
      return options === undefined
        ? realFn(dirPath as realFs.PathLike)
        : realFn(
            dirPath as realFs.PathLike,
            options as Parameters<typeof realFs.readdirSync>[1],
          )
    },

    parseSync(
      realFn: (
        filename: string,
        sourceText: string,
        options?: unknown,
      ) => unknown,
      filename: string,
      sourceText: string,
      options?: unknown,
    ): unknown {
      const optKey = options === undefined ? '' : JSON.stringify(options)
      const key = `${filename}\0${optKey}`
      const cached = astCache.get(key)
      if (cached && cached.source === sourceText) {
        return cached.result
      }
      const result =
        options === undefined
          ? realFn(filename, sourceText)
          : realFn(filename, sourceText, options)
      if (
        sourceText.length <= MAX_CACHED_FILE_BYTES &&
        astCache.size < MAX_AST_CACHE_ENTRIES
      ) {
        astCache.set(key, { source: sourceText, result })
      }
      return result
    },
  }

  ;(globalThis as Record<PropertyKey, unknown>)[WORKER_VFS_KEY] = hooks

  const virtualFsSource = buildVirtualFsSource()
  const virtualRolldownSource = buildVirtualRolldownSource()

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier === 'node:fs' || specifier === 'fs') &&
        context.parentURL !== VIRTUAL_FS_URL
      ) {
        return { shortCircuit: true, url: VIRTUAL_FS_URL }
      }
      if (
        specifier === 'rolldown/utils' &&
        context.parentURL !== VIRTUAL_ROLLDOWN_URL
      ) {
        return { shortCircuit: true, url: VIRTUAL_ROLLDOWN_URL }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url === VIRTUAL_FS_URL) {
        return { format: 'module', shortCircuit: true, source: virtualFsSource }
      }
      if (url === VIRTUAL_ROLLDOWN_URL) {
        return {
          format: 'module',
          shortCircuit: true,
          source: virtualRolldownSource,
        }
      }
      return nextLoad(url, context)
    },
  })

  return {
    beginObservation() {
      activeTouched = new Set<string>()
      activeTouchedDirs = new Set<string>()
      activeUsedDirWalk = false
      activeTouchedExternal = false
    },
    endObservation() {
      const touched = activeTouched ? [...activeTouched] : []
      const touchedDirs = activeTouchedDirs ? [...activeTouchedDirs] : []
      const usedDirWalk = activeUsedDirWalk
      const touchedExternal = activeTouchedExternal
      activeTouched = undefined
      activeTouchedDirs = undefined
      activeUsedDirWalk = false
      activeTouchedExternal = false
      return {
        touchedDirs,
        touchedExternal,
        touchedFiles: touched,
        usedDirWalk,
      }
    },
    invalidate(changedRelPaths?: readonly string[] | undefined) {
      if (!changedRelPaths) {
        utf8Cache.clear()
        existsCache.clear()
        readdirCache.clear()
        astCache.clear()
        return
      }
      for (let i = 0, { length } = changedRelPaths; i < length; i += 1) {
        const rel = normalizePath(changedRelPaths[i]!)
        utf8Cache.delete(rel)
        existsCache.delete(rel)
        const dir = path.posix.dirname(rel)
        readdirCache.delete(`names\0${dir}`)
        readdirCache.delete(`dirents\0${dir}`)
      }
      if (changedRelPaths.length > 0) {
        astCache.clear()
      }
    },
  }
}
