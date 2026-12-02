import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { select } from './catalog.mts'
import { parseConfig } from './config.mts'

export const PROFILE_LAYERS = Object.freeze({
  javascript: Object.freeze([]),
  rust: Object.freeze(['rust', 'cargo']),
  cpp: Object.freeze(['cpp']),
  go: Object.freeze(['go']),
  wasm: Object.freeze([]),
})

export const UNIVERSAL_LAYER = 'universal'

function pathDepth(value) {
  return value === '.' ? 0 : value.split('/').length
}

function compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.vowen',
  'build',
  'catalog',
  'coverage',
  'docs',
  'dist',
  'node_modules',
  'target',
  'template',
  'test',
  'tests',
  'upstream',
  'vendor',
])

function isMarkerFile(directory, entry) {
  if (!entry || entry.isDirectory()) {
    return false
  }
  if (entry.isFile()) {
    return true
  }
  try {
    return statSync(path.join(directory, entry.name)).isFile()
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return false
    }
    throw error
  }
}

function hasAnyMarkerFile(directory, entryMap, names) {
  return names.some(name => isMarkerFile(directory, entryMap.get(name)))
}

function hasGitMarkerEntry(directory, entryMap) {
  const entry = entryMap.get('.git')
  if (!entry) {
    return false
  }
  if (entry.isFile() || entry.isDirectory()) {
    return true
  }
  try {
    statSync(path.join(directory, '.git'))
    return true
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      return false
    }
    throw error
  }
}

function readPackageManifest(directory) {
  const packagePath = path.join(directory, 'package.json')
  try {
    return JSON.parse(readFileSync(packagePath, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw new Error(`Cannot inspect ${packagePath}: ${error.message}`)
  }
}

function packageUsesNpm(directory, entryMap, manifest) {
  if (!manifest) {
    return false
  }
  if (typeof manifest.packageManager === 'string') {
    return manifest.packageManager.startsWith('npm@')
  }
  return hasAnyMarkerFile(directory, entryMap, [
    'package-lock.json',
    'npm-shrinkwrap.json',
  ])
}

function detectProfiles(directory, entryMap) {
  const packageRoot = isMarkerFile(directory, entryMap.get('package.json'))
  const rustRoot = isMarkerFile(directory, entryMap.get('Cargo.toml'))
  const packageManifest = packageRoot
    ? readPackageManifest(directory)
    : undefined
  const profiles = []
  if (packageRoot) {
    profiles.push({
      profile: 'javascript',
      conditions: packageUsesNpm(directory, entryMap, packageManifest)
        ? ['npm']
        : [],
    })
  }
  if (rustRoot) {
    profiles.push({ profile: 'rust', conditions: [] })
  }
  if (isMarkerFile(directory, entryMap.get('go.mod'))) {
    profiles.push({ profile: 'go', conditions: [] })
  }
  if (
    hasAnyMarkerFile(directory, entryMap, ['CMakeLists.txt', 'meson.build'])
  ) {
    profiles.push({ profile: 'cpp', conditions: [] })
  }
  return { profiles, packageManifest, rustRoot }
}

function isWorkspaceRoot(directory, entryMap, packageManifest, rustRoot) {
  if (
    hasAnyMarkerFile(directory, entryMap, [
      'go.work',
      'pnpm-workspace.yaml',
      'lerna.json',
    ])
  ) {
    return true
  }
  if (packageManifest?.workspaces) {
    return true
  }
  if (!rustRoot) {
    return false
  }
  const cargo = readFileSync(path.join(directory, 'Cargo.toml'), 'utf8')
  return /^\[workspace\]\s*$/m.test(cargo)
}

export function discoverRepositoryContexts(root) {
  const contexts = []
  const workspaceRoots = []
  const nestedRepositories = []

  function visit(directory, relative) {
    const entries = readdirSync(directory, { withFileTypes: true })
    const entryMap = new Map()
    for (const entry of entries) {
      entryMap.set(entry.name, entry)
    }

    if (relative && hasGitMarkerEntry(directory, entryMap)) {
      nestedRepositories.push(relative)
      return
    }

    const { profiles, packageManifest, rustRoot } = detectProfiles(
      directory,
      entryMap,
    )
    if (profiles.length) {
      const contextPath = relative || '.'
      contexts.push(
        ...profiles.map(({ profile, conditions }) => ({
          path: contextPath,
          profile,
          conditions,
        })),
      )
    }

    if (isWorkspaceRoot(directory, entryMap, packageManifest, rustRoot)) {
      workspaceRoots.push(relative || '.')
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || IGNORED_DIRECTORIES.has(entry.name)) {
        continue
      }
      visit(
        path.join(directory, entry.name),
        relative ? `${relative}/${entry.name}` : entry.name,
      )
    }
  }

  visit(root, '')
  const sortedContexts = contexts.toSorted(
    (left, right) =>
      pathDepth(left.path) - pathDepth(right.path) ||
      compare(left.path, right.path) ||
      compare(left.profile, right.profile),
  )

  return {
    schemaVersion: 1,
    contexts: sortedContexts,
    topology: {
      shape:
        workspaceRoots.length && !nestedRepositories.length
          ? 'mono'
          : nestedRepositories.length ||
              new Set(contexts.map(context => context.path)).size > 1
            ? 'unknown'
            : 'solo',
      workspaceRoots: [...new Set(workspaceRoots)].toSorted(compare),
      nestedRepositories: nestedRepositories.toSorted(compare),
      multiRepository: nestedRepositories.length
        ? 'nested-repositories-detected'
        : 'not-inferred',
    },
  }
}

export function resolveRepositoryContext(value) {
  const config = parseConfig(value)
  const contexts = config.contexts
    .map(context => {
      const conditions = [...(context.conditions || [])].toSorted(compare)
      return {
        path: context.path,
        profile: context.profile,
        conditions,
        layers: [
          UNIVERSAL_LAYER,
          ...PROFILE_LAYERS[context.profile],
          ...conditions,
        ],
      }
    })
    .toSorted(
      (left, right) =>
        pathDepth(left.path) - pathDepth(right.path) ||
        compare(left.path, right.path) ||
        compare(left.profile, right.profile),
    )

  return {
    schemaVersion: 1,
    universal: UNIVERSAL_LAYER,
    snippets: select(config.snippets).map(entry => entry.id),
    contexts,
  }
}
