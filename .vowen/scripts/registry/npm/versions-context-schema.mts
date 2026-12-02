/*
 * @file Schema for the package VERSIONS tab's `window.__context__` payload:
 *   `https://www.npmjs.com/package/<name>?activeTab=versions`.
 *
 *   Why this page is worth a module. The staged views are per-scope and answer
 *   "what is queued right now". The versions tab answers a broader question in
 *   ONE read: for every version in a package's history, what lifecycle state
 *   does npm put it in. That is cheaper than walking the staged queue and it
 *   covers versions the queue has already drained.
 *
 *   OBSERVATION STATUS: the payload is NOT observed. See
 *   {@link VERSIONS_CONTEXT_OBSERVATION}. Reading the page needs a signed-in
 *   session, and an anonymous `x-spiferack: 1` fetch is answered by a
 *   Cloudflare interstitial, so the payload KEY NAMES below are inferred and
 *   every one of them is optional. What IS observed is the page's rendered
 *   link contract, and {@link parseStagedVersionLinks} reads that instead, so
 *   this module still yields a confirmed answer when the guesses miss.
 *
 *   Anchored on keys, query parameters, and visible words. Never on class
 *   names: `_42eeba3c` and its neighbours are content-digest hashes that
 *   rotate on every npm deploy, so a matcher built on one is broken by design.
 */

import { Type } from '@sinclair/typebox'

import type { Static } from '@sinclair/typebox'

/**
 * What is and is not confirmed about this page, in one string, so an operator
 * reading a surprising result learns the provenance without reading the file.
 *
 * Kept as data rather than prose in a comment because the reader prints it in
 * its `--json` output: a consumer of that JSON must be able to tell a modelled
 * shape from a measured one.
 */
export const VERSIONS_CONTEXT_OBSERVATION =
  'unobserved: the versions-tab __context__ payload keys are inferred, not measured. The rendered link contract (filterPackage/filterVersion) and the "Staged" pill text ARE observed. Payload reads fall back to the markup reader.'

/**
 * Every lifecycle state npm reports for an exact version.
 *
 * A structural mirror of vowen-lib's `NpmVersionStatus`, which is confirmed:
 * it backs the token-only `/-/package/<name>/version/<v>/status` read. Mirrored
 * rather than imported because the installed utilities package does not
 * export `npm/registry/stage` yet, the same reason `staged-cross-check.mts`
 * mirrors its registry row type.
 */
export type NpmVersionLifecycle =
  | 'blocked'
  | 'deleted'
  | 'published'
  | 'staged'
  | 'validating'

/**
 * The lifecycle vocabulary as a lookup, so a string off an untrusted payload
 * can be checked against it without a chain of comparisons.
 */
export const NPM_VERSION_LIFECYCLES: readonly NpmVersionLifecycle[] = [
  'blocked',
  'deleted',
  'published',
  'staged',
  'validating',
]

/**
 * One version row as the versions tab is believed to carry it.
 *
 * Every field is optional and `additionalProperties` stays open, which is the
 * only honest shape for an unobserved payload: a closed or required-field
 * schema would reject the real thing on first contact. Both spellings of the
 * status field are declared because npm has used `status` on the registry row
 * and nothing proves the web row agrees.
 */
export const VersionsRowSchema = Type.Object(
  {
    date: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    downloads: Type.Optional(Type.Union([Type.Number(), Type.String()])),
    stageId: Type.Optional(Type.String()),
    status: Type.Optional(Type.String()),
    version: Type.Optional(Type.String()),
    versionStatus: Type.Optional(Type.String()),
  },
  {
    additionalProperties: true,
    description:
      'One row of the versions tab. Inferred, not observed: every field is optional so a mismatch degrades to "the page did not say" rather than a validation failure.',
  },
)

/**
 * The packument subset the versions tab renders from.
 *
 * `distTags` is the field with confirmed meaning: a `staged` dist-tag beside
 * `latest` is how npm marks a held release, which `access-context-schema.mts`
 * already relies on for the profile inventory.
 */
export const VersionsPackumentSchema = Type.Object(
  {
    distTags: Type.Optional(Type.Record(Type.String(), Type.String())),
    name: Type.Optional(Type.String()),
    time: Type.Optional(Type.Record(Type.String(), Type.String())),
    versions: Type.Optional(
      Type.Union([
        Type.Array(VersionsRowSchema),
        Type.Record(Type.String(), Type.Unknown()),
      ]),
    ),
  },
  { additionalProperties: true },
)

/**
 * The versions tab's `window.__context__.context` subset.
 *
 * `versions` is declared at BOTH depths because the page could carry the list
 * top level or under the packument, and no observation settles which. The
 * extractor tries both rather than betting on one.
 */
export const VersionsContextSchema = Type.Object(
  {
    'dist-tags': Type.Optional(Type.Record(Type.String(), Type.String())),
    package: Type.Optional(Type.String()),
    packageVersion: Type.Optional(Type.Unknown()),
    packument: Type.Optional(VersionsPackumentSchema),
    stagedPublishingEnabled: Type.Optional(Type.Boolean()),
    versions: Type.Optional(
      Type.Union([
        Type.Array(VersionsRowSchema),
        Type.Record(Type.String(), Type.Unknown()),
      ]),
    ),
  },
  {
    additionalProperties: true,
    description:
      'The versions tab payload. UNOBSERVED: see VERSIONS_CONTEXT_OBSERVATION. Consumers should treat a miss as "the page did not say".',
  },
)

export type VersionsContext = Static<typeof VersionsContextSchema>
export type VersionsPackument = Static<typeof VersionsPackumentSchema>
export type VersionsRow = Static<typeof VersionsRowSchema>

/**
 * One version's lifecycle state, with the evidence that produced it.
 *
 * `source` is not decoration. A `markup` row was read off the rendered page
 * and is confirmed; a `payload` row came from an inferred key. A caller that
 * cannot tell them apart cannot weigh them.
 */
export interface VersionStatusRow {
  readonly source: 'markup' | 'payload'
  readonly stageId?: string | undefined
  readonly status?: NpmVersionLifecycle | undefined
  readonly statusText?: string | undefined
  readonly version: string
}

/**
 * The versions tab URL for a package. Percent-encoded so a scoped name's `/`
 * cannot escape the path segment.
 */
export function versionsTabUrl(packageName: string): string {
  return `https://www.npmjs.com/package/${encodeURI(packageName)}?activeTab=versions`
}

/**
 * The staged-packages URL the versions tab links a held version to.
 *
 * OBSERVED. This is the contract the page's own anchors use, and it is what
 * makes the versions tab a usable index: a `filterPackage`/`filterVersion`
 * pair on a row is npm telling you that row is in the staged queue.
 */
export function stagedPackagesFilterUrl(config: {
  packageName: string
  scope: string
  version: string
}): string {
  const cfg = { __proto__: null, ...config } as typeof config
  const scope = encodeURIComponent(cfg.scope)
  const pkg = encodeURIComponent(cfg.packageName)
  const version = encodeURIComponent(cfg.version)
  return `https://www.npmjs.com/settings/${scope}/staged-packages?filterPackage=${pkg}&filterVersion=${version}`
}

/**
 * A status string reduced to the lifecycle token it names, or undefined when
 * it names none.
 *
 * Letters only and lowercased, so `Staged`, `STAGED`, and a pill rendered as
 * `staged ` all land on one token. Undefined is a real answer the caller must
 * keep: npm inventing a sixth state should read as "unrecognized", never get
 * silently rounded to a state this code already knows.
 */
export function normalizeVersionStatus(
  value: string | undefined,
): NpmVersionLifecycle | undefined {
  if (!value) {
    return undefined
  }
  const token = value.toLowerCase().replace(/[^a-z]/g, '')
  for (let i = 0, { length } = NPM_VERSION_LIFECYCLES; i < length; i += 1) {
    if (NPM_VERSION_LIFECYCLES[i] === token) {
      return NPM_VERSION_LIFECYCLES[i]
    }
  }
  return undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function rowsFromList(value: unknown): VersionsRow[] {
  if (Array.isArray(value)) {
    return value.filter(
      row => typeof row === 'object' && row !== null,
    ) as VersionsRow[]
  }
  if (typeof value === 'object' && value !== null) {
    // A version-keyed map. The KEY carries the version, which a row read
    // positionally would drop.
    const out: VersionsRow[] = []
    for (const [version, raw] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const row = typeof raw === 'object' && raw !== null ? { ...raw } : {}
      out.push({ version, ...row } as VersionsRow)
    }
    return out
  }
  return []
}

/**
 * Every version row the payload carries, from whichever depth holds it.
 *
 * Both depths are read and merged by version, top level winning, because the
 * page could carry the list in either place and reading only one would report
 * an empty history as fact.
 */
export function collectVersionsRows(context: VersionsContext): VersionsRow[] {
  const byVersion = new Map<string, VersionsRow>()
  for (const row of rowsFromList(context.packument?.versions)) {
    const version = asString(row.version)
    if (version) {
      byVersion.set(version, row)
    }
  }
  for (const row of rowsFromList(context.versions)) {
    const version = asString(row.version)
    if (version) {
      byVersion.set(version, row)
    }
  }
  return [...byVersion.values()]
}

/**
 * The per-version lifecycle rows the PAYLOAD reports.
 *
 * Marked `source: 'payload'` because the key names it reads are inferred. A
 * row whose status string matches no known lifecycle keeps its raw text in
 * `statusText` rather than being dropped, so an unrecognized state surfaces
 * instead of vanishing.
 */
export function versionStatusesFromContext(
  context: VersionsContext,
): VersionStatusRow[] {
  const rows: VersionStatusRow[] = []
  const stagedTag =
    context.packument?.distTags?.['staged'] ?? context['dist-tags']?.['staged']
  for (const row of collectVersionsRows(context)) {
    const version = asString(row.version)
    if (!version) {
      continue
    }
    const statusText = asString(row.status) ?? asString(row.versionStatus)
    const status =
      normalizeVersionStatus(statusText) ??
      (version === stagedTag ? 'staged' : undefined)
    rows.push({
      source: 'payload',
      stageId: asString(row.stageId),
      status,
      statusText,
      version,
    })
  }
  return rows
}

// The staged-packages link the versions tab puts on a held row. Anchored on
// the QUERY PARAMETERS, which are the page's own contract, and tolerant of
// their order and of HTML-escaped ampersands. Never on the anchor's class:
// those are rotating content digests.
const STAGED_LINK_PATTERNS: readonly RegExp[] = [
  /staged-packages\?filterPackage=(?<pkg>[^"'&\s]+)(?:&|&amp;)filterVersion=(?<version>[^"'&\s]+)/gi,
  /staged-packages\?filterVersion=(?<version>[^"'&\s]+)(?:&|&amp;)filterPackage=(?<pkg>[^"'&\s]+)/gi,
]

function decodeParam(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * The versions the rendered page links into the staged queue.
 *
 * OBSERVED, and the reason this module is useful even with an unmodelled
 * payload: a `filterPackage`/`filterVersion` anchor is npm stating that this
 * exact version sits in the staged queue. Rows are `source: 'markup'` and
 * carry a confirmed `staged` status.
 *
 * The `staged` status is asserted from the LINK, not from the pill text, so a
 * restyled or relabelled pill cannot break it.
 */
export function parseStagedVersionLinks(html: string): VersionStatusRow[] {
  if (!html) {
    return []
  }
  const seen = new Set<string>()
  const rows: VersionStatusRow[] = []
  for (let i = 0, { length } = STAGED_LINK_PATTERNS; i < length; i += 1) {
    const pattern = STAGED_LINK_PATTERNS[i]!
    // A fresh regex per scan: these carry `g`, so a shared instance would
    // resume from the previous call's lastIndex and skip the first matches.
    const scan = new RegExp(pattern.source, pattern.flags)
    let match = scan.exec(html)
    while (match) {
      const version = decodeParam(match.groups?.['version'] ?? '')
      if (version && !seen.has(version)) {
        seen.add(version)
        rows.push({ source: 'markup', status: 'staged', version })
      }
      match = scan.exec(html)
    }
  }
  return rows
}

// The versions tab's own words for a held release. Matched case-insensitively
// against page text so a copy tweak in punctuation or casing does not silently
// stop matching. Present only to CORROBORATE a link, never to assert a status
// on its own: the words appear in explanatory copy that is not tied to any one
// row.
const STAGED_COPY_MARKERS: readonly RegExp[] = [
  /maintainer approval is required/i,
  /review it in staged packages/i,
]

/**
 * Whether the page carries npm's staged explanatory copy.
 *
 * A true here means the page is a versions tab that knows about staging. It
 * does NOT identify which version is staged: {@link parseStagedVersionLinks}
 * does that, and this only confirms the page would have said so.
 */
export function hasStagedCopy(html: string): boolean {
  if (!html) {
    return false
  }
  for (let i = 0, { length } = STAGED_COPY_MARKERS; i < length; i += 1) {
    if (STAGED_COPY_MARKERS[i]!.test(html)) {
      return true
    }
  }
  return false
}

/**
 * The payload rows and the markup rows as one list, markup winning.
 *
 * Markup wins on purpose. A markup row was read off what npm actually
 * rendered; a payload row came from an inferred key, and while the payload is
 * richer it is the half that is unobserved.
 */
export function mergeVersionStatuses(
  payloadRows: readonly VersionStatusRow[],
  markupRows: readonly VersionStatusRow[],
): VersionStatusRow[] {
  const byVersion = new Map<string, VersionStatusRow>()
  for (const row of payloadRows) {
    byVersion.set(row.version, row)
  }
  for (const row of markupRows) {
    const existing = byVersion.get(row.version)
    byVersion.set(row.version, {
      ...existing,
      ...row,
      stageId: row.stageId ?? existing?.stageId,
      statusText: row.statusText ?? existing?.statusText,
    })
  }
  return [...byVersion.values()].toSorted((a, b) =>
    a.version < b.version ? -1 : a.version > b.version ? 1 : 0,
  )
}

/**
 * The versions a merged read reports as still pre-publication.
 *
 * `blocked` is excluded deliberately: it is a refusal, not a delay, so a
 * caller polling this list for "still working" would wait on it forever.
 */
export function pendingVersions(
  rows: readonly VersionStatusRow[],
): VersionStatusRow[] {
  return rows.filter(
    row => row.status === 'staged' || row.status === 'validating',
  )
}
