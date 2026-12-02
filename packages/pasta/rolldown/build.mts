// Vowen module replacements and unreachable-module assertions for Rolldown.
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const DEFAULT_REGISTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../packages',
)
function packageName(specifier) {
  return specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0]
}
function targetFor(exports, subpath, conditions) {
  function choose(value, match) {
    if (value === null) return null
    if (typeof value === 'string')
      return match === undefined ? value : value.replaceAll('*', match)
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = choose(item, match)
        if (found) return found
      }
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value))
        if (conditions.has(key)) return choose(item, match)
    }
    return null
  }
  if (typeof exports === 'string' || Array.isArray(exports) || exports === null)
    return subpath === '.' ? choose(exports) : null
  if (!Object.keys(exports).some(key => key.startsWith('.')))
    return subpath === '.' ? choose(exports) : null
  if (Object.hasOwn(exports, subpath)) return choose(exports[subpath])
  for (const key of Object.keys(exports)
    .filter(k => k.includes('*'))
    .sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length)) {
    const [start, end] = key.split('*')
    if (subpath.startsWith(start) && subpath.endsWith(end))
      return choose(
        exports[key],
        subpath.slice(start.length, end ? -end.length : undefined),
      )
  }
  return null
}
export function vowenReplacements({
  registry = DEFAULT_REGISTRY,
  packages = [],
  unreachable = {},
  report = 'vowen-reachability.json',
} = {}) {
  const manifest = JSON.parse(
    readFileSync(path.join(registry, 'manifest.json'), 'utf8'),
  )
  const entries = new Map(
    manifest.npm
      .filter(([, entry]) => entry.available !== false)
      .map(([, entry]) => [entry.package, entry]),
  )
  const selected = new Set(packages)
  const replaced = new Map()
  const virtual = new Map()
  const stubPrefix = '\0vowen-unreachable:'
  for (const name of packages)
    if (!entries.has(name)) throw new Error(`Unknown replacement: ${name}`)
  for (const [specifier, assertion] of Object.entries(unreachable)) {
    if (!assertion.reason || !Array.isArray(assertion.exports))
      throw new Error(
        `Unreachable assertion needs reason and exports: ${specifier}`,
      )
    if (
      assertion.exports.some(
        name => name !== 'default' && !/^[A-Za-z_$][\w$]*$/.test(name),
      )
    )
      throw new Error('Invalid stub export name')
    virtual.set(stubPrefix + specifier, assertion)
  }
  return {
    name: 'vowen-package-replacements',
    buildStart() {
      replaced.clear()
    },
    resolveId(source, importer, options = {}) {
      if (Object.hasOwn(unreachable, source))
        return { id: stubPrefix + source, moduleSideEffects: false }
      if (
        source.startsWith('.') ||
        path.isAbsolute(source) ||
        source.startsWith('\0')
      )
        return null
      const name = packageName(source)
      const original = name.startsWith('@vowen/')
        ? [...entries.values()].find(e => e.name === name)?.package
        : name
      // Scoped local names are accepted only for dependencies of selected replacements.
      const insideRegistry =
        importer &&
        path.resolve(importer).startsWith(path.resolve(registry) + path.sep)
      if (
        !selected.has(original) &&
        !(insideRegistry && name.startsWith('@vowen/'))
      )
        return null
      const entry = entries.get(original)
      if (!entry) return null
      const directory = path.join(registry, entry.directory)
      const pkg = JSON.parse(
        readFileSync(path.join(directory, 'package.json'), 'utf8'),
      )
      const subpath = source === name ? '.' : '.' + source.slice(name.length)
      const conditions = new Set([
        'node',
        'default',
        options.kind === 'require-call' ? 'require' : 'import',
      ])
      const target =
        pkg.exports === undefined
          ? subpath === '.'
            ? './' + (pkg.main || 'index.js')
            : subpath
          : targetFor(pkg.exports, subpath, conditions)
      if (!target || !target.startsWith('./'))
        throw new Error(`Replacement does not export ${source}`)
      const id = path.resolve(directory, target)
      if (!id.startsWith(path.resolve(directory) + path.sep) || !existsSync(id))
        throw new Error(`Missing replacement target: ${source}`)
      replaced.set(source, { source, id, version: pkg.version })
      // Respect side effects unless the replacement's own package declares none.
      return {
        id,
        ...(pkg.sideEffects === false ? { moduleSideEffects: false } : {}),
      }
    },
    load(id) {
      const assertion = virtual.get(id)
      if (!assertion) return null
      return assertion.exports
        .map(name =>
          name === 'default'
            ? `export default function () { throw new Error('Vowen: unreachable module executed') }`
            : `export function ${name}() { throw new Error('Vowen: unreachable module executed') }`,
        )
        .join('\n')
    },
    generateBundle(options, bundle) {
      const rendered = new Map()
      for (const chunk of Object.values(bundle))
        if (chunk.type === 'chunk') {
          for (const [id, details] of Object.entries(chunk.modules)) {
            rendered.set(id, {
              bytes: details.renderedLength,
              renderedExports: details.renderedExports,
              removedExports: details.removedExports,
            })
            if (virtual.has(id) && details.renderedLength > 0)
              this.error(
                `Vowen unreachable assertion failed: ${id.slice(stubPrefix.length)} (${virtual.get(id).reason})`,
              )
          }
        }
      if (report)
        this.emitFile({
          type: 'asset',
          fileName: report,
          source:
            JSON.stringify(
              {
                schemaVersion: 1,
                replacements: [...replaced.values()].map(entry => ({
                  ...entry,
                  output: rendered.get(entry.id) || null,
                })),
                unreachable: [...virtual].map(([id, assertion]) => ({
                  specifier: id.slice(stubPrefix.length),
                  reason: assertion.reason,
                  removed: !rendered.has(id) || rendered.get(id).bytes === 0,
                })),
              },
              null,
              2,
            ) + '\n',
        })
    },
  }
}
