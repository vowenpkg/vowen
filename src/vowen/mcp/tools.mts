import { readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { createWarmLawEngine } from '../../../packages/check/codify/warm-law-engine.mts'
import {
  createPackageMetadataToolHandler,
  PACKAGE_METADATA_TOOL,
} from '../../../packages/mcp/metadata/package.mts'
import {
  agentAssets,
  catalog,
  contextAssets,
  readCatalogSource,
  SOURCE,
} from '../catalog.mts'
import { codemods } from '../codemod.mts'
import { plan, summary } from '../plan.mts'
import { discoverRepositoryContexts } from '../context.mts'
import { contents } from '../files.mts'
const object = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const string = { type: 'string', minLength: 1, maxLength: 1000 }
export const tools = [
  {
    name: 'discover_assets',
    description:
      'List canonical Vowen settings and agent assets with explicit applicability, review/read-only, install, and executable readiness metadata. Nothing is installed or enabled.',
    inputSchema: object({
      profile: { type: 'string', maxLength: 100 },
      kind: {
        type: 'string',
        enum: [
          'setting',
          'skill',
          'rule',
          'agent',
          'command',
          'agent-guidance',
          'hook',
          'hook-support',
          'skill-support',
        ],
      },
    }),
  },
  {
    name: 'inspect_asset',
    description:
      'Read a discovered setting or agent asset source and its applicability/readiness metadata. Does not write or install files.',
    inputSchema: object({ id: string }, ['id']),
  },
  {
    name: 'discover_contexts',
    description:
      'Read-only scan for package and language contexts, workspace roots, and nested repositories. Does not change project config or files.',
    inputSchema: object({ root: string }, ['root']),
  },
  {
    name: 'suggest_snippets',
    description:
      'Find relevant active AND archived Vowen snippets. Archived means retained, not forbidden. Results include adaptation and test limitations. Records impressions, not uses.',
    inputSchema: object(
      { query: string, limit: { type: 'integer', minimum: 1, maximum: 30 } },
      ['query'],
    ),
  },
  {
    name: 'get_snippet',
    description:
      'Inspect source, dependencies and destination requirements before adapting a snippet. Records inspection, not use.',
    inputSchema: object({ id: string }, ['id']),
  },
  {
    name: 'preview_inline',
    description:
      'Read-only repository preview, including dependency closure, conflicts and travelling tests. Does not apply changes or count a copy. Use Vowen CLI to apply after review.',
    inputSchema: object(
      {
        ids: { type: 'array', items: string, minItems: 1, maxItems: 30 },
        root: string,
      },
      ['ids', 'root'],
    ),
  },
  {
    name: 'record_use',
    description:
      'Record a confirmed copy/inlining only AFTER the agent has used the snippet. Use a unique eventId for that operation; retries with that ID are deduplicated. No project paths or code are stored.',
    inputSchema: object({ id: string, eventId: string }, ['id', 'eventId']),
  },
  {
    name: 'usage_stats',
    description:
      'Read local impression, inspection, preview and confirmed-copy counts. Missing history does not mean unused.',
    inputSchema: object({}),
  },
  {
    name: 'review_lifecycle',
    description:
      'Suggest active/archived changes based on confirmed uses and tracking age. Impressions do not count. Unknown historic use is stated explicitly; no automatic moves.',
    inputSchema: object({
      inactiveDays: { type: 'integer', minimum: 1, maximum: 3650 },
      restoreUses: { type: 'integer', minimum: 1, maximum: 100 },
      pinned: { type: 'array', items: string, maxItems: 1000 },
    }),
  },
  {
    name: 'set_status',
    description:
      'Explicitly set local active, archived or removed status. Removed hides the entry locally; source remains recoverable. Does not delete source or change the catalog checkout.',
    inputSchema: object(
      {
        id: string,
        status: { type: 'string', enum: ['active', 'archived', 'removed'] },
      },
      ['id', 'status'],
    ),
  },
  {
    name: 'check_edit',
    description:
      'Run the warm pre-edit Code-is-Law engine (40 source invariants, Rolldown hygiene, output/timeless-doc guards) on proposed file content and return violations plus a ready-to-apply auto-fix patch. Read-only; does not write files.',
    inputSchema: object(
      {
        root: string,
        filePath: string,
        content: { type: 'string', minLength: 0, maxLength: 524_288 },
        includePatch: { type: 'boolean' },
      },
      ['root', 'filePath', 'content'],
    ),
  },
  PACKAGE_METADATA_TOOL,
].map(t => ({
  ...t,
  annotations: {
    readOnlyHint: [
      'discover_contexts',
      'usage_stats',
      'review_lifecycle',
      'discover_assets',
      'inspect_asset',
      'check_edit',
      'lookup_package_metadata',
    ].includes(t.name),
    destructiveHint: false,
    idempotentHint: [
      'record_use',
      'review_lifecycle',
      'check_edit',
      'lookup_package_metadata',
    ].includes(t.name),
    openWorldHint: t.name === 'lookup_package_metadata',
  },
}))
const validators = {
  object(value, schema) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Expected argument object')
    }
    for (const key of schema.required) {
      if (!Object.hasOwn(value, key)) {
        throw new Error('Missing argument: ' + key)
      }
    }
    for (const key of Object.keys(value)) {
      if (!schema.properties[key]) {
        throw new Error('Unknown argument: ' + key)
      }
      validate(value[key], schema.properties[key])
    }
  },
  string(value, schema) {
    if (
      typeof value !== 'string' ||
      value.length < (schema.minLength ?? 0) ||
      value.length > (schema.maxLength ?? 1000) ||
      (schema.enum && !schema.enum.includes(value))
    ) {
      throw new Error('Invalid string argument')
    }
  },
  boolean(value) {
    if (typeof value !== 'boolean') {
      throw new Error('Invalid boolean argument')
    }
  },
  integer(value, schema) {
    if (
      !Number.isSafeInteger(value) ||
      value < schema.minimum ||
      value > schema.maximum
    ) {
      throw new Error('Invalid numeric argument')
    }
  },
  array(value, schema) {
    if (
      !Array.isArray(value) ||
      value.length < (schema.minItems ?? 0) ||
      value.length > schema.maxItems
    ) {
      throw new Error('Invalid array argument')
    }
    for (let i = 0, { length } = value; i < length; i += 1) {
      validate(value[i], schema.items)
    }
  },
}
function validate(value, schema) {
  validators[schema.type](value, schema)
}

export function assetDetails(asset, source) {
  return {
    id: asset.id,
    profile: asset.profile,
    sourcePath: asset.source,
    target: asset.target,
    content: source,
    kind: asset.kind,
    applicability:
      asset.applicability ??
      (asset.profile === 'universal'
        ? 'Declared universal context setting'
        : `Declared for the ${asset.profile} context profile`),
    readOnly: asset.readOnly ?? true,
    executable: asset.executable ?? false,
    readiness: asset.readiness ?? 'source-only',
    installState: asset.installState ?? 'disabled',
    dependencies: asset.dependencies ?? [],
    externalDependencies: asset.externalDependencies ?? [],
    unresolvedDependencies: asset.unresolvedDependencies ?? [],
    supportPaths: asset.supportPaths ?? [],
    supportFiles: asset.supportFiles ?? [],
  }
}

const toolsByName = new Map(tools.map(t => [t.name, t]))

function stripAssetInternals(asset) {
  const result = {}
  for (const [key, value] of Object.entries(asset)) {
    if (key !== 'source' && key !== 'files' && key !== 'supportFiles') {
      result[key] = value
    }
  }
  return result
}

export function service(
  store,
  now = () => Date.now(),
  readAssetSource = asset => contents(SOURCE, asset.source),
  lawEngine = createWarmLawEngine(),
  lookupPackageMetadata = createPackageMetadataToolHandler(),
) {
  const audit = JSON.parse(
    readFileSync(
      path.join(SOURCE, 'packages/check/quality/modules.json'),
      'utf8',
    ),
  )
  const lifecycle = JSON.parse(
    readFileSync(path.join(SOURCE, 'src/vowen/catalog/lifecycle.json'), 'utf8'),
  )
  const entries = catalog().map(e => ({ ...e }))
  const known = new Set(entries.map(e => e.id))
  const baseById = new Map(entries.map(e => [e.id, e]))
  const primordialArchive = JSON.parse(
    readFileSync(path.join(SOURCE, 'packages/prim/archive.json'), 'utf8'),
  )
  entries.push({
    id: 'reference/cli/prim-ai',
    description: primordialArchive.integration,
    search: 'prim-ai provider receiver classification',
    status: primordialArchive.status,
    reason: primordialArchive.reason,
    readiness:
      'reference only; external provider integration needs explicit adaptation',
    files: Object.fromEntries(
      primordialArchive.files.map(file => ['packages/prim/' + file, null]),
    ),
    referenceOnly: true,
  })
  for (const m of audit.modules) {
    const id = 'utility/' + m.id.replace(/\.[cm]?[jt]s$/, '')
    const entry = baseById.get(id)
    if (entry) {
      entry.search = m.summary + ' ' + m.methods.map(f => f.name).join(' ')
    } else {
      entries.push({
        id: 'reference/' + m.id,
        description: m.summary,
        search: m.methods.map(f => f.name).join(' '),
        ...lifecycle.modules[m.id],
        files: { [m.file.replace(/^catalog\//, '')]: null },
        referenceOnly: true,
      })
    }
  }
  for (const name of codemods({ archived: true })) {
    entries.push({
      id: 'function/' + name,
      description: 'Insert function module at a vowen:inline marker: ' + name,
      ...(lifecycle.modules[name + '.mts'] || {
        status: 'active',
        readiness: 'consumer syntax and behavior review required',
      }),
      files: { ['packages/pasta/codemods/functions/' + name + '.js']: null },
      functionOnly: true,
    })
  }
  for (const e of entries) {
    e.idLower = e.id.toLowerCase()
    e.textLower = `${e.description} ${e.search ?? ''}`.toLowerCase()
  }
  const byId = new Map(entries.map(e => [e.id, e]))
  const get = id => {
    const e = byId.get(id)
    if (!e) {
      throw new Error('Unknown snippet: ' + id)
    }
    return e
  }
  const status = (e, stats) => stats.get(e.id)?.status ?? e.status
  const describe = (e, stats) => ({
    id: e.id,
    description: e.description,
    status: status(e, stats),
    readiness: e.readiness,
    reason: e.reason,
    dependencies: e.dependencies || [],
    referenceOnly: !!e.referenceOnly,
    functionOnly: !!e.functionOnly,
  })
  return {
    call(name, args = {}) {
      if (name === 'catalog_list') {
        const requestedStatus = args.status ?? 'active'
        if (!['active', 'archived', 'all'].includes(requestedStatus)) {
          throw new Error('Invalid catalog status')
        }
        return catalog({
          status: requestedStatus === 'all' ? undefined : requestedStatus,
        }).map(
          ({
            id,
            description,
            dependencies,
            status: entryStatus,
            readiness,
          }) => ({
            id,
            description,
            status: entryStatus,
            readiness,
            dependencies: dependencies || [],
          }),
        )
      }
      if (name === 'codemods_list') {
        return codemods()
      }
      const tool = toolsByName.get(name)
      if (!tool) {
        throw new Error('Unknown tool: ' + name)
      }
      validate(args, tool.inputSchema)
      let cachedStats
      const getStats = () => (cachedStats ??= store.stats())
      const handlers = {
        discover_assets: () => {
          return [...contextAssets(), ...agentAssets()]
            .filter(asset => !args.profile || asset.profile === args.profile)
            .filter(asset => !args.kind || asset.kind === args.kind)
            .map(stripAssetInternals)
        },
        inspect_asset: () => {
          const asset = [...contextAssets(), ...agentAssets()].find(
            item => item.id === args.id,
          )
          if (!asset) {
            throw new Error('Unknown or unavailable asset: ' + args.id)
          }
          const source = readAssetSource(asset)
          if (source === null) {
            throw new Error('Missing context asset source: ' + asset.source)
          }
          return assetDetails(asset, source)
        },
        discover_contexts: () => {
          let root
          try {
            root = realpathSync(args.root)
          } catch (error) {
            throw new Error(`Cannot resolve repository root: ${error.message}`)
          }
          if (!statSync(root).isDirectory()) {
            throw new Error('Context discovery root must be a directory')
          }
          return discoverRepositoryContexts(root)
        },
        check_edit: () => {
          return lawEngine.evaluatePreEdit({
            rootDir: args.root,
            filePath: args.filePath,
            content: args.content,
            includePatch: args.includePatch ?? true,
          })
        },
        lookup_package_metadata: () => {
          return lookupPackageMetadata(args)
        },
        usage_stats: () => {
          const stats = getStats()
          return {
            trackingSince: store.startedAt,
            entries: [...stats].map(([id, usage]) => ({ id, ...usage })),
          }
        },
        suggest_snippets: () => {
          const stats = getStats()
          const query = args.query
            .toLowerCase()
            .replace(
              /safe[ -]?delete|safe[ -]?remove|cleanup/g,
              'safe-delete cleanup',
            )
          const terms = query.split(/[^\p{L}\p{N}-]+/u).filter(Boolean)
          if (!terms.length) {
            throw new Error('Query needs searchable words')
          }
          const matches = entries
            .filter(e => status(e, stats) !== 'removed')
            .map(e => ({
              e,
              score: terms.reduce(
                (n, term) =>
                  n +
                  (e.idLower.includes(term) ? 5 : 0) +
                  (e.textLower.includes(term) ? 1 : 0),
                0,
              ),
            }))
            .filter(x => x.score)
            .toSorted(
              (a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id),
            )
            .slice(0, args.limit ?? 10)
          for (const { e } of matches) {
            store.record(e.id, 'suggested')
          }
          return {
            snippets: matches.map(({ e, score }) => ({
              ...describe(e, stats),
              score,
            })),
            policy:
              'Both active and archived are searched without an archive ranking penalty. Inspect and tailor before copying; readiness is separate from lifecycle.',
          }
        },
        get_snippet: () => {
          const stats = getStats()
          const e = get(args.id)
          store.record(e.id, 'inspected')
          return {
            ...describe(e, stats),
            sources: Object.entries(
              e.source ? { ...e.files, [e.source]: null } : e.files,
            ).map(([file, target]) => {
              const source = readCatalogSource(file)
              if (source === null) {
                throw new Error(`Missing catalog source: ${file}`)
              }
              return { target, source }
            }),
            context: [
              'Choose the receiving Node version and module format.',
              'Inject storage roots, cwd and provider configuration; do not inherit origin branding.',
              'Review dependent modules, caller-owned state and cancellation/error contracts.',
              'Run travelling tests and add cases for the receiving project; import checks are not full method coverage.',
            ],
            command: e.functionOnly
              ? `vowen codemod ${e.id.slice(9)} --file <relative-file> --root <repo> --dry-run`
              : e.referenceOnly
                ? null
                : `vowen inline ${e.id} --root <repo> --dry-run`,
          }
        },
        preview_inline: () => {
          const stats = getStats()
          for (const id of args.ids) {
            const e = get(id)
            if (!known.has(id) || status(e, stats) === 'removed') {
              throw new Error(
                'Use an available catalog ID for inline preview: ' + id,
              )
            }
          }
          const proposal = plan(args.root, args.ids)
          const previewIds = args.ids
          for (let i = 0, { length } = previewIds; i < length; i += 1) {
            store.record(previewIds[i], 'previewed')
          }
          return {
            ...summary(proposal),
            context: args.ids.map(id => describe(get(id), stats)),
            next: 'Review the plan, then apply with the Vowen CLI. Call record_use only after a successful copy.',
          }
        },
        record_use: () => {
          get(args.id)
          return { recorded: store.record(args.id, 'copied', args.eventId) }
        },
        set_status: () => {
          get(args.id)
          store.record(args.id, args.status)
          return {
            id: args.id,
            status: args.status,
            scope: 'local MCP catalog; source retained',
          }
        },
        review_lifecycle: () => {
          const stats = getStats()
          const pinned = new Set(args.pinned ?? [])
          const validatePinned = () => {
            for (const id of pinned) {
              get(id)
            }
          }
          validatePinned()
          const activeDependencies = new Set(
            entries
              .filter(e => status(e, stats) === 'active')
              .flatMap(e => e.dependencies || []),
          )
          const inactiveMs = (args.inactiveDays ?? 180) * 86_400_000
          const recommendations = []
          for (const e of entries) {
            const usage = stats.get(e.id) ?? {
              suggested: 0,
              inspected: 0,
              previewed: 0,
              copied: 0,
            }
            const current = status(e, stats)
            if (pinned.has(e.id) || current === 'removed') {
              continue
            }
            if (
              current === 'archived' &&
              copiesSinceStatus(usage) >= (args.restoreUses ?? 2)
            ) {
              recommendations.push({
                id: e.id,
                from: current,
                to: 'active',
                reason:
                  'Repeated confirmed copies; review readiness before restoring.',
                usage,
              })
            }
            if (
              current === 'active' &&
              !activeDependencies.has(e.id) &&
              now() -
                Math.max(
                  usage.lastUsedAt ?? store.startedAt,
                  usage.statusAt ?? store.startedAt,
                ) >=
                inactiveMs
            ) {
              recommendations.push({
                id: e.id,
                from: current,
                to: 'archived',
                reason:
                  'No recent observed copy; historic/offline use is unknown. Review before archiving.',
                usage,
              })
            }
          }
          return {
            trackingSince: store.startedAt,
            recommendations,
            policy:
              'Recommendations only. Pins and active dependents prevent archive suggestions. No source deletion.',
          }
        },
      }
      return handlers[name]()
    },
  }
}

function copiesSinceStatus(usage) {
  return usage.copiesSinceStatus ?? usage.copied
}
