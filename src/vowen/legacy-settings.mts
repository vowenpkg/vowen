import { parseConfig } from './config.mts'

const ROOT_FIELDS = new Set([
  '$schema',
  'schemaVersion',
  'repoName',
  'repo',
  'build',
  'secondaries',
  'release',
  'capabilities',
  'ai',
  'docs',
  'workspace',
  'vitest',
  'bornTested',
  'typedVerdicts',
  'gitAuthors',
])
const BUILD_FIELDS = new Set([
  'from',
  'type',
  'runtime',
  'coverageArtifacts',
  'bundlesVendoredDeps',
])
const RELEASE_FIELDS = new Set([
  'versionSource',
  'artifactWorkflow',
  'githubAssetWorkflow',
  'ghcrWorkflow',
  'latestDistTagBranch',
  'versionPolicy',
  'changelog',
  'github',
  'ghcr',
  'publishedPackages',
  'releaseLine',
])
const WORKSPACE_FIELDS = new Set([
  'catalogDriftIgnore',
  'allowBuilds',
  'blockExoticSubdeps',
  'minimumReleaseAge',
  'minimumReleaseAgeExclude',
  'resolutionMode',
  'trustPolicy',
])

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function pick(value, keys) {
  if (!isRecord(value)) {
    return undefined
  }
  const result = Object.fromEntries(
    keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]),
  )
  return Object.keys(result).length ? result : undefined
}

function optionalRecord(value, key) {
  if (!Object.hasOwn(value, key)) {
    return undefined
  }
  if (!isRecord(value[key])) {
    throw new TypeError(`${key} must be an object`)
  }
  return value[key]
}

function reportUnknown(value, known, prefix, unresolved) {
  if (!isRecord(value)) {
    return
  }
  for (const key of Object.keys(value)) {
    if (!known.has(key)) {
      unresolved.push(`${prefix}.${key}`)
    }
  }
}

function mapRepository(value, project, unresolved) {
  if (Object.hasOwn(value, 'repoName')) {
    project.repository = { name: value.repoName }
    if (typeof value.repoName !== 'string') {
      throw new TypeError('repoName must be a string')
    }
  }
  const repo = optionalRecord(value, 'repo')
  if (!repo) {
    return
  }
  reportUnknown(repo, new Set(['type']), 'repo', unresolved)
  if (Object.hasOwn(repo, 'type')) {
    project.repository = { ...project.repository, shape: repo.type }
  }
}

function mapBuild(value, project, unresolved) {
  const source = optionalRecord(value, 'build')
  if (!source) {
    return
  }
  const fields = pick(source, [...BUILD_FIELDS])
  if (!fields) {
    reportUnknown(source, BUILD_FIELDS, 'build', unresolved)
    return
  }
  const { from, type, bundlesVendoredDeps, ...rest } = fields
  const build = {
    ...rest,
    ...(Object.hasOwn(fields, 'from') ? { source: from } : {}),
    ...(Object.hasOwn(fields, 'type') ? { artifact: type } : {}),
    ...(Object.hasOwn(fields, 'bundlesVendoredDeps')
      ? { bundlesVendoredDependencies: bundlesVendoredDeps }
      : {}),
  }
  if (Object.keys(build).length) {
    project.build = build
  }
  reportUnknown(source, BUILD_FIELDS, 'build', unresolved)
}

function mapSecondaries(value, release, unresolved) {
  if (!Object.hasOwn(value, 'secondaries')) {
    return
  }
  if (!Array.isArray(value.secondaries)) {
    throw new TypeError('secondaries must be an array')
  }
  release.targets = value.secondaries.map((target, index) => {
    if (!isRecord(target)) {
      throw new TypeError(`secondaries[${index}] must be an object`)
    }
    reportUnknown(
      target,
      new Set(['from', 'type']),
      `secondaries[${index}]`,
      unresolved,
    )
    return { source: target.from, artifact: target.type }
  })
}

function mapRelease(value, project, unresolved) {
  const source = optionalRecord(value, 'release')
  const release = {
    ...pick(
      source,
      [...RELEASE_FIELDS].filter(x => x !== 'releaseLine'),
    ),
  }
  const line = pick(source?.releaseLine, [
    'branch',
    'boundaryTag',
    'tagPattern',
  ])
  if (line) {
    release.line = line
  }
  reportUnknown(source, RELEASE_FIELDS, 'release', unresolved)
  reportUnknown(
    source?.releaseLine,
    new Set(['branch', 'boundaryTag', 'tagPattern']),
    'release.releaseLine',
    unresolved,
  )
  mapSecondaries(value, release, unresolved)
  if (Object.keys(release).length) {
    project.release = release
  }
}

function mapCapabilities(value, project, unresolved) {
  const source = optionalRecord(value, 'capabilities')
  if (!source) {
    return undefined
  }
  const fields = ['cargo', 'cpp', 'go', 'swift']
  const selected = pick(source, fields)
  const capabilities = selected
    ? Object.fromEntries(
        Object.entries(selected).map(([key, paths]) => [
          key,
          Array.isArray(paths) ? [...new Set(paths)] : paths,
        ]),
      )
    : undefined
  if (capabilities) {
    project.capabilities = capabilities
  }
  reportUnknown(source, new Set(fields), 'capabilities', unresolved)
  return capabilities
}

function mapAssistance(value, project, unresolved) {
  const source = optionalRecord(value, 'ai')
  if (!source) {
    return
  }
  const assistance = pick(source, ['localAssist', 'localAssistWorkflow'])
  if (assistance) {
    project.assistance = {
      ...(Object.hasOwn(assistance, 'localAssist')
        ? { local: assistance.localAssist }
        : {}),
      ...(Object.hasOwn(assistance, 'localAssistWorkflow')
        ? { localWorkflow: assistance.localAssistWorkflow }
        : {}),
    }
  }
  reportUnknown(
    source,
    new Set(['localAssist', 'localAssistWorkflow']),
    'ai',
    unresolved,
  )
}

function mapDocumentation(value, project, unresolved) {
  const source = optionalRecord(value, 'docs')
  if (!source) {
    return
  }
  const docs = pick(source, ['surfaces', 'apiMd', 'llmsTxt'])
  if (docs) {
    project.documentation = docs
  }
  reportUnknown(
    source,
    new Set(['surfaces', 'apiMd', 'llmsTxt']),
    'docs',
    unresolved,
  )
}

function mapWorkspace(value, project, unresolved) {
  const source = optionalRecord(value, 'workspace')
  if (!source) {
    return
  }
  const workspace = pick(source, [...WORKSPACE_FIELDS])
  if (workspace) {
    project.workspace = workspace
  }
  reportUnknown(source, WORKSPACE_FIELDS, 'workspace', unresolved)
}

function mapQuality(value, project, unresolved) {
  const quality = {}
  const vitest = optionalRecord(value, 'vitest')
  if (vitest) {
    reportUnknown(vitest, new Set(['lanes']), 'vitest', unresolved)
    if (Object.hasOwn(vitest, 'lanes')) {
      if (!isRecord(vitest.lanes)) {
        throw new TypeError('vitest.lanes must be an object')
      }
      quality.testLanes = vitest.lanes
    }
  }
  for (const [sourceKey, targetKey] of [
    ['bornTested', 'untestedEntryScripts'],
    ['typedVerdicts', 'untypedHookVerdicts'],
  ]) {
    const section = optionalRecord(value, sourceKey)
    if (section) {
      const paths = pick(section, ['grandfathered'])
      if (paths) {
        quality[targetKey] = paths
      }
      reportUnknown(section, new Set(['grandfathered']), sourceKey, unresolved)
    }
  }
  for (const key of ['maxWorkers', 'nonIsolated', 'pool']) {
    if (Object.hasOwn(vitest ?? {}, key)) {
      unresolved.push(`vitest.${key}`)
    }
  }
  if (Object.keys(quality).length) {
    project.quality = quality
  }
}

function mapGitIdentity(value, project, unresolved) {
  const source = optionalRecord(value, 'gitAuthors')
  if (!source) {
    return
  }
  for (const key of ['canonical', 'denylist']) {
    if (Object.hasOwn(source, key) && !isRecord(source[key])) {
      throw new TypeError(`gitAuthors.${key} must be an object`)
    }
  }
  if (Object.hasOwn(source, 'aliases') && !Array.isArray(source.aliases)) {
    throw new TypeError('gitAuthors.aliases must be an array')
  }
  const identity = {}
  const canonical = pick(source.canonical, ['name', 'email'])
  const denylist = pick(source.denylist, ['emails', 'names'])
  const aliases = source.aliases?.map((alias, index) => {
    if (!isRecord(alias)) {
      throw new TypeError(`gitAuthors.aliases[${index}] must be an object`)
    }
    reportUnknown(
      alias,
      new Set(['name', 'email']),
      `gitAuthors.aliases[${index}]`,
      unresolved,
    )
    return pick(alias, ['name', 'email']) ?? {}
  })
  if (canonical) {
    identity.canonical = canonical
  }
  if (denylist) {
    identity.denylist = denylist
  }
  if (aliases?.length) {
    identity.aliases = aliases
  }
  if (Object.keys(identity).length) {
    project.git = { identity }
  }
  reportUnknown(
    source,
    new Set(['$comment', 'canonical', 'aliases', 'denylist']),
    'gitAuthors',
    unresolved,
  )
  reportUnknown(
    source.canonical,
    new Set(['name', 'email']),
    'gitAuthors.canonical',
    unresolved,
  )
  reportUnknown(
    source.denylist,
    new Set(['emails', 'names']),
    'gitAuthors.denylist',
    unresolved,
  )
  if (Object.hasOwn(source, '$comment')) {
    unresolved.push('gitAuthors.$comment')
  }
}

function addContext(contexts, path, profile) {
  const key = path.toLowerCase()
  const previous = contexts.get(key)
  if (!previous) {
    contexts.set(key, { path, profile })
    return true
  }
  return previous.profile === profile
}

function mapCapabilityContexts(capabilities, contexts, unresolved) {
  const profiles = { cargo: 'rust', cpp: 'cpp', go: 'go' }
  const conflicts = new Set()
  for (const [capability, profile] of Object.entries(profiles)) {
    const paths = capabilities?.[capability] ?? []
    if (!Array.isArray(paths)) {
      throw new TypeError(`capabilities.${capability} must be an array`)
    }
    for (const contextPath of paths) {
      if (typeof contextPath !== 'string') {
        throw new TypeError(
          `capabilities.${capability} must contain repository-relative paths`,
        )
      }
      const key = contextPath.toLowerCase()
      if (conflicts.has(key) || !addContext(contexts, contextPath, profile)) {
        contexts.delete(key)
        conflicts.add(key)
        unresolved.push(`capabilities.${capability} context conflict`)
      }
    }
  }
  return conflicts
}

function mapContexts(value, capabilities, contexts, unresolved) {
  mapCapabilityContexts(capabilities, contexts, unresolved)
  if (capabilities?.swift !== undefined && !Array.isArray(capabilities.swift)) {
    throw new TypeError('capabilities.swift must be an array')
  }
  if (capabilities?.swift?.length) {
    unresolved.push('capabilities.swift context (no supported profile)')
  }
  if (value.build?.type === 'rust' && !capabilities?.cargo?.length) {
    unresolved.push('build.type context (no Cargo package path)')
  }
}

export function mapLegacySettings(value) {
  if (!isRecord(value)) {
    throw new TypeError('Legacy settings must be a JSON object')
  }
  const unresolved = Object.keys(value).filter(key => !ROOT_FIELDS.has(key))
  const project = {}
  mapRepository(value, project, unresolved)
  mapBuild(value, project, unresolved)
  mapRelease(value, project, unresolved)
  const capabilities = mapCapabilities(value, project, unresolved)
  mapAssistance(value, project, unresolved)
  mapDocumentation(value, project, unresolved)
  mapWorkspace(value, project, unresolved)
  mapQuality(value, project, unresolved)
  mapGitIdentity(value, project, unresolved)
  const contexts = new Map()
  mapContexts(value, capabilities, contexts, unresolved)
  const config = {
    $schema: './config.schema.json',
    schemaVersion: 2,
    snippets: [],
    contexts: [...contexts.values()].toSorted((left, right) =>
      left.path.localeCompare(right.path),
    ),
    ...(Object.keys(project).length ? { project } : {}),
  }
  parseConfig(config)
  return { config, unresolved: [...new Set(unresolved)].toSorted() }
}
