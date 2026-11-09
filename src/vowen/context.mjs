import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { select } from './catalog.mjs'
import { parseConfig } from './config.mjs'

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

function directoryMarkers(directory, names) {
  return names.some(name => {
    try {
      return statSync(path.join(directory, name)).isFile()
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        return false
      }
      throw error
    }
  })
}

function hasGitMarker(directory) {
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

function packageUsesNpm(directory) {
  const packagePath = path.join(directory, 'package.json')
  try {
    const manifest = JSON.parse(readFileSync(packagePath, 'utf8'))
    if (typeof manifest.packageManager === 'string') {
      return manifest.packageManager.startsWith('npm@')
    }
    return directoryMarkers(directory, [
      'package-lock.json',
      'npm-shrinkwrap.json',
    ])
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false
    }
    throw new Error(`Cannot inspect ${packagePath}: ${error.message}`)
  }
}

function detectProfiles(directory) {
  const packageRoot = directoryMarkers(directory, ['package.json'])
  const rustRoot = directoryMarkers(directory, ['Cargo.toml'])
  const profiles = []
  if (packageRoot) {
    profiles.push({
      profile: 'javascript',
      conditions: packageUsesNpm(directory) ? ['npm'] : [],
    })
  }
  if (rustRoot) {
    profiles.push({ profile: 'rust', conditions: [] })
  }
  if (directoryMarkers(directory, ['go.mod'])) {
    profiles.push({ profile: 'go', conditions: [] })
  }
  if (directoryMarkers(directory, ['CMakeLists.txt', 'meson.build'])) {
    profiles.push({ profile: 'cpp', conditions: [] })
  }
  return { profiles, packageRoot, rustRoot }
}

function isWorkspaceRoot(directory, packageRoot, rustRoot) {
  if (
    directoryMarkers(directory, [
      'go.work',
      'pnpm-workspace.yaml',
      'lerna.json',
    ])
  ) {
    return true
  }
  if (packageRoot) {
    const manifest = JSON.parse(
      readFileSync(path.join(directory, 'package.json'), 'utf8'),
    )
    if (manifest.workspaces) {
      return true
    }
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
    if (relative && hasGitMarker(directory)) {
      nestedRepositories.push(relative)
      return
    }

    const { profiles, packageRoot, rustRoot } = detectProfiles(directory)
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

    if (isWorkspaceRoot(directory, packageRoot, rustRoot)) {
      workspaceRoots.push(relative || '.')
    }

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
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
  contexts.sort(
    (left, right) =>
      pathDepth(left.path) - pathDepth(right.path) ||
      compare(left.path, right.path) ||
      compare(left.profile, right.profile),
  )

  return {
    schemaVersion: 1,
    contexts,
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
