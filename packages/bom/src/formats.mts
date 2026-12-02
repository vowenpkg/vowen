/**
 * @file CycloneDX 1.5/1.6 and SPDX 2.3 document builders, SBOM aggregation,
 *   and deterministic SBOM anomaly detection powered by `@vowen/purl`.
 */

import { createHash, randomUUID } from 'node:crypto'

import { PackageURL } from '../../purl/index.mts'
import type {
  BomComponent,
  BomDependency,
  CycloneDxDocument,
  CycloneDxSpecVersion,
  SpdxDocument,
  SpdxPackage,
  SpdxRelationship,
} from './types.mts'

export const BOM_TOOL_NAME = '@vowen/bom'
export const BOM_TOOL_VERSION = '0.1.0'
const DETERMINISTIC_TIMESTAMP = '1970-01-01T00:00:00.000Z'

function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function deduplicateComponents(
  components: readonly BomComponent[],
): BomComponent[] {
  const byRef = new Map<string, BomComponent>()
  for (const comp of components) {
    if (!byRef.has(comp['bom-ref'])) {
      byRef.set(comp['bom-ref'], comp)
    }
  }
  return [...byRef.values()].toSorted((a, b) =>
    a['bom-ref'] < b['bom-ref'] ? -1 : a['bom-ref'] > b['bom-ref'] ? 1 : 0,
  )
}

export function mergeDependencies(
  dependencies: readonly BomDependency[],
): BomDependency[] {
  const byRef = new Map<string, Set<string>>()
  for (const dep of dependencies) {
    let set = byRef.get(dep.ref)
    if (!set) {
      set = new Set<string>()
      byRef.set(dep.ref, set)
    }
    for (const target of dep.dependsOn ?? []) {
      if (target !== dep.ref) {
        set.add(target)
      }
    }
  }
  return [...byRef.entries()]
    .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([ref, targets]) => ({
      ref,
      ...(targets.size > 0 ? { dependsOn: [...targets].toSorted() } : {}),
    }))
}

export function buildCycloneDxDocument(input: {
  readonly specVersion?: CycloneDxSpecVersion | undefined
  readonly rootComponent?: BomComponent | undefined
  readonly components: readonly BomComponent[]
  readonly dependencies: readonly BomDependency[]
  readonly deterministic?: boolean | undefined
}): CycloneDxDocument {
  const specVersion: CycloneDxSpecVersion = input.specVersion ?? '1.6'
  const components = deduplicateComponents(input.components)
  const dependencies = mergeDependencies(input.dependencies)
  const seed = JSON.stringify({
    root: input.rootComponent?.['bom-ref'] ?? '',
    refs: components.map(c => c['bom-ref']),
  })
  const serialNumber = `urn:uuid:${
    input.deterministic ? deterministicUuid(seed) : randomUUID()
  }`
  const timestamp = input.deterministic
    ? DETERMINISTIC_TIMESTAMP
    : new Date().toISOString()

  return {
    bomFormat: 'CycloneDX',
    specVersion,
    serialNumber,
    version: 1,
    metadata: {
      timestamp,
      tools: {
        components: [
          {
            type: 'application',
            name: BOM_TOOL_NAME,
            version: BOM_TOOL_VERSION,
          },
        ],
      },
      ...(input.rootComponent ? { component: input.rootComponent } : {}),
    },
    components,
    dependencies,
  }
}

export function aggregateSboms(
  documents: readonly CycloneDxDocument[],
  options: {
    readonly specVersion?: CycloneDxSpecVersion | undefined
    readonly deterministic?: boolean | undefined
  } = {},
): CycloneDxDocument {
  const rootComponent = documents.find(d => d.metadata.component)?.metadata
    .component
  const allComponents: BomComponent[] = []
  const allDependencies: BomDependency[] = []
  for (const doc of documents) {
    allComponents.push(...doc.components)
    allDependencies.push(...doc.dependencies)
  }
  return buildCycloneDxDocument({
    specVersion: options.specVersion ?? documents[0]?.specVersion ?? '1.6',
    rootComponent,
    components: allComponents,
    dependencies: allDependencies,
    deterministic: options.deterministic,
  })
}

function spdxIdForRef(ref: string): string {
  const slug = ref.replace(/[^A-Za-z0-9.-]/gu, '-').slice(0, 64)
  const hash = createHash('sha256').update(ref).digest('hex').slice(0, 10)
  return `SPDXRef-Package-${slug}-${hash}`
}

export function toSpdxDocument(
  cdx: CycloneDxDocument,
  options: { readonly deterministic?: boolean | undefined } = {},
): SpdxDocument {
  const rootComp = cdx.metadata.component
  const docName = rootComp
    ? rootComp.group
      ? `${rootComp.group}/${rootComp.name}`
      : rootComp.name
    : 'sbom'
  const idByRef = new Map<string, string>()
  const packages: SpdxPackage[] = []
  const relationships: SpdxRelationship[] = []

  const addPackage = (comp: BomComponent): string => {
    const existing = idByRef.get(comp['bom-ref'])
    if (existing) {
      return existing
    }
    const id = spdxIdForRef(comp['bom-ref'])
    idByRef.set(comp['bom-ref'], id)
    const fullName = comp.group ? `${comp.group}/${comp.name}` : comp.name
    const license = comp.licenses?.[0]?.license.id
    packages.push({
      SPDXID: id,
      name: fullName,
      ...(comp.version !== undefined ? { versionInfo: comp.version } : {}),
      downloadLocation: 'NOASSERTION',
      filesAnalyzed: false,
      ...(license ? { licenseConcluded: license } : {}),
      externalRefs: [
        {
          referenceCategory: 'PACKAGE-MANAGER',
          referenceType: 'purl',
          referenceLocator: comp.purl,
        },
      ],
    })
    return id
  }

  if (rootComp) {
    const rootId = addPackage(rootComp)
    relationships.push({
      spdxElementId: 'SPDXRef-DOCUMENT',
      relationshipType: 'DESCRIBES',
      relatedSpdxElement: rootId,
    })
  }
  for (const comp of cdx.components) {
    const id = addPackage(comp)
    if (!rootComp) {
      relationships.push({
        spdxElementId: 'SPDXRef-DOCUMENT',
        relationshipType: 'DESCRIBES',
        relatedSpdxElement: id,
      })
    }
  }
  for (const dep of cdx.dependencies) {
    const fromId = idByRef.get(dep.ref)
    if (!fromId) {
      continue
    }
    for (const targetRef of dep.dependsOn ?? []) {
      const toId = idByRef.get(targetRef)
      if (toId) {
        relationships.push({
          spdxElementId: fromId,
          relationshipType: 'DEPENDS_ON',
          relatedSpdxElement: toId,
        })
      }
    }
  }

  const serialUuid = cdx.serialNumber.replace(/^urn:uuid:/u, '')
  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: docName,
    documentNamespace: `https://vowen.dev/spdx/${encodeURIComponent(docName)}-${serialUuid}`,
    creationInfo: {
      created: options.deterministic
        ? DETERMINISTIC_TIMESTAMP
        : cdx.metadata.timestamp,
      creators: [`Tool: ${BOM_TOOL_NAME}-${BOM_TOOL_VERSION}`],
    },
    packages,
    relationships,
  }
}

export interface BomAnomaly {
  readonly kind: 'duplicate-versions' | 'invalid-purl' | 'missing-version'
  readonly packageKey: string
  readonly message: string
}

export function findBomAnomalies(
  components: readonly BomComponent[],
): BomAnomaly[] {
  const versionsByKey = new Map<string, Set<string>>()
  const anomalies: BomAnomaly[] = []

  for (const comp of components) {
    const parsed = PackageURL.tryFromString(comp.purl)
    if (!parsed.ok) {
      anomalies.push({
        kind: 'invalid-purl',
        packageKey: comp.name,
        message: `Component "${comp.name}" has an invalid PURL "${comp.purl}".`,
      })
      continue
    }
    const purl = parsed.value
    const key = purl.namespace
      ? `${purl.type}:${purl.namespace}/${purl.name}`
      : `${purl.type}:${purl.name}`
    if (!purl.version) {
      anomalies.push({
        kind: 'missing-version',
        packageKey: key,
        message: `Component "${key}" has no pinned version.`,
      })
      continue
    }
    let set = versionsByKey.get(key)
    if (!set) {
      set = new Set<string>()
      versionsByKey.set(key, set)
    }
    set.add(purl.version)
  }

  for (const key of [...versionsByKey.keys()].toSorted()) {
    const versions = [...(versionsByKey.get(key) ?? [])].toSorted()
    if (versions.length > 1) {
      anomalies.push({
        kind: 'duplicate-versions',
        packageKey: key,
        message: `Duplicate versions of ${key}: ${versions.join(', ')}.`,
      })
    }
  }
  return anomalies
}
