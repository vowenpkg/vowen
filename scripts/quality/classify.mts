import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = p => JSON.parse(readFileSync(path.join(root, p), 'utf8'))
const classify = m => ({
  status:
    ['Retain in archive', 'Archive by default'].includes(m.recommendation) ||
    m.findings.length
      ? 'archived'
      : 'active',
  reason: m.findings.length
    ? 'Known defect; retain for repair before copying.'
    : m.rationale,
  readiness: m.findings.length
    ? 'repair required'
    : m.brandCoupling || m.storageCoupling
      ? 'context adaptation required'
      : m.tests.length
        ? 'module behavior evidence'
        : 'behavior review required',
})
export function classifyCatalog({ audit, manifest, overrides }) {
  if (overrides.schemaVersion !== 1) {
    throw new Error('Unsupported lifecycle override version')
  }
  const modules = Object.fromEntries(
    audit.modules.map(m => [m.id, classify(m)]),
  )
  const entries = Object.fromEntries(
    manifest.entries.map(e => {
      const m = audit.modules.find(
        candidate =>
          'utility/' + candidate.id.replace(/\.[cm]?[jt]s$/, '') === e.id,
      )
      return [
        e.id,
        m
          ? classify(m)
          : {
              status: 'active',
              reason:
                'Retain explicit repository tooling and module replacements.',
              readiness: 'consumer contract review required',
            },
      ]
    }),
  )
  const blocked = new Map(manifest.entries.map(e => [e.id, new Set()]))
  for (const [id, override] of Object.entries(overrides.entries)) {
    if (
      !entries[id] ||
      override.status !== 'archived' ||
      !override.reason ||
      !override.readiness
    ) {
      throw new Error(`Invalid lifecycle archive override: ${id}`)
    }
    blocked.get(id).add(id)
    entries[id] = { ...override }
  }
  propagateIntegrationBlocks(manifest, blocked)
  for (const [id, roots] of blocked) {
    if (roots.size === 0) {
      continue
    }
    const blockedBy = [...roots].toSorted()
    entries[id] = {
      ...entries[id],
      status: 'archived',
      readiness: 'context adaptation required',
      reason:
        overrides.entries[id]?.reason ||
        `Dependency context requires adaptation: ${blockedBy.join(', ')}. Retain in archive for explicit selection and specialization.`,
      blockedBy,
    }
  }
  for (const module of audit.modules) {
    const id = 'utility/' + module.id.replace(/\.[cm]?[jt]s$/, '')
    if (blocked.get(id)?.size) {
      modules[module.id] = { ...entries[id] }
    }
  }
  return {
    schemaVersion: 1,
    policy:
      'active, archived, removed; no automatic deletion; archive remains explicitly selectable',
    entries,
    modules,
  }
}

function propagateIntegrationBlocks(manifest, blocked) {
  // Only maintained integration blocks propagate. Independent known defects
  // retain their existing classification without archiving unrelated tools.
  let changed = true
  while (changed) {
    changed = false
    for (const entry of manifest.entries) {
      const roots = blocked.get(entry.id)
      for (const dependency of entry.dependencies || []) {
        if (!blocked.has(dependency)) {
          throw new Error(
            `Unknown lifecycle dependency: ${entry.id} -> ${dependency}`,
          )
        }
        for (const integration of blocked.get(dependency)) {
          if (!roots.has(integration)) {
            roots.add(integration)
            changed = true
          }
        }
      }
    }
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const lifecycle = classifyCatalog({
    audit: read('packages/check/quality/modules.json'),
    manifest: read('src/vowen/catalog/manifest.json'),
    overrides: read('src/vowen/catalog/lifecycle-overrides.json'),
  })
  writeFileSync(
    path.join(root, 'src/vowen/catalog/lifecycle.json'),
    JSON.stringify(lifecycle, null, 2) + '\n',
  )
  console.log(
    Object.values(lifecycle.entries).reduce((counts, entry) => {
      counts[entry.status] = (counts[entry.status] || 0) + 1
      return counts
    }, {}),
  )
}
