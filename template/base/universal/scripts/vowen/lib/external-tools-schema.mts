/*
 * @file Canonical TypeBox schema for the keel's external-tools data files.
 *   Every tool-data file across the keel uses one container shape — `{ tools:
 *   { <name>: ToolEntry } }`:
 *
 *   - build/release tools — `.config/repo/external-tools.json`,
 *   - security-hook tools —
 *     `scripts/vowen/setup/security/external-tools.json`,
 *   - CLI-VFS-bundled tools — `packages/cli/bundle-tools.json`. They share the
 *     `origin` discriminant + `CommonToolFields` base. The `bundled` flag marks
 *     a tool embedded into a built artifact (the CLI VFS), so "is this
 *     bundled?" is a data property rather than "which file is it in?". Validate
 *     at every load boundary with `parseToolsConfig` so a shape drift (a renamed
 *     field, a wrong nesting, a missing required field) fails at parse time with
 *     a path-listed message, instead of surfacing later as an
 *     undefined-at-runtime throw.
 *
 */

import { Type } from '@sinclair/typebox'
import type { Static, TSchema } from '@sinclair/typebox'

import { parseSchema, validateSchema } from './schema-validate.mts'

import {
  CanonicalPlatformKey,
  ChecksumValue,
  Integrity,
  MisePolicy,
  NpmRef,
  Platforms,
  PreservedPlatforms,
  SoakBypass,
} from './external-tools-schema-fields.mts'
export {
  CanonicalPlatformKey,
  ChecksumValue,
  Integrity,
  IntegrityWithProvenance,
  MisePolicy,
  NpmRef,
  PlatformEntry,
  Platforms,
  SoakBypass,
} from './external-tools-schema-fields.mts'

// ── CommonToolFields ────────────────────────────────────────────────────

const commonToolFields = {
  // The on-disk binary name a tool installs to, when it differs from the tool
  // id (e.g. sfw-free / sfw-enterprise both install a `sfw` binary).
  binaryName: Type.Optional(Type.String()),
  // Marks a tool embedded into a built artifact (the CLI VFS).
  bundled: Type.Optional(Type.Boolean()),
  // checksum map: key → hex sha256 (bundle-tools) or { asset, sha256 }
  // (external-tools per-platform). See ChecksumValue.
  checksums: Type.Optional(Type.Record(Type.String(), ChecksumValue)),
  // Every file that must carry the same value as `version`. `version` is the
  // single source of truth and each entry here is a copy kept in step with
  // it, so the sync check reads one direction only and there is never a
  // question of which file wins.
  //
  // Format is `<repo-relative-path>#<locator>`, where the locator kind is
  // implied by the file: `rust-toolchain.toml#toolchain.channel`,
  // `go.mod#toolchain`, `docker/vowen/rust-base.Dockerfile#ARG RUST_VERSION`,
  // `scripts/vowen/update/cargo.mts#RUST_UPDATER_TOOLCHAIN`. A whole-file
  // pin (`.node-version`) takes the path with no `#`.
  derived: Type.Optional(Type.Array(Type.String())),
  description: Type.Optional(Type.String()),
  // Package managers a firewall/sfw tool shims.
  ecosystems: Type.Optional(Type.Array(Type.String())),
  // Custom install directory for tools shared across keel checkouts.
  installDir: Type.Optional(Type.String()),
  // npm SRI (sha512-…) for bundle-tools compatibility. Union with provenance
  // object form so any entry can carry audit metadata.
  integrity: Type.Optional(Integrity),
  // Human-readable notes — a single line or a list.
  notes: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())])),
  npm: Type.Optional(NpmRef),
  // PackageURL (pkg:npm/name@version) for security-hook tools.
  purl: Type.Optional(Type.String()),
  // Optional repository reference (for variants where it's not required).
  repository: Type.Optional(Type.String()),
  // A dated soak-bypass for a freshly-published pin (see SoakBypass).
  soakBypass: Type.Optional(SoakBypass),
  // Upstream source repo URL + its tag for a tool built from source rather
  // than fetched as a release artifact. MAY fold into `git` or a future
  // `source-build` origin.
  source: Type.Optional(Type.String()),
  sourceTag: Type.Optional(Type.String()),
  // ISO date (YYYY-MM-DD) a pinned version was selected, security tools.
  versionDate: Type.Optional(Type.String()),
  // oxlint-disable-next-line keel/prefer-refined-record -- TypeBox
} satisfies Record<string, TSchema>

// ── Advanced platform fields ────────────────────────────────────────────

const advancedPlatformFields = {
  // libc-specific addons (e.g. extra extraction steps for musl).
  libcAddons: Type.Optional(Type.Record(Type.String(), Type.String())),
  // Canonical platforms deliberately not shipped (e.g. sfw-free has no
  // win32-arm64). DATA field; the installer handles the skip.
  missingPlatforms: Type.Optional(Type.Array(CanonicalPlatformKey)),
  // canonical→canonical fallback (e.g. win32-arm64 → win32-x64 under emulation).
  platformFallback: Type.Optional(
    Type.Record(Type.String(), CanonicalPlatformKey),
  ),
  // A hook/script name for custom post-install steps (e.g. Windows hardlinks).
  postInstall: Type.Optional(Type.String()),
  // oxlint-disable-next-line keel/prefer-refined-record -- TypeBox
} satisfies Record<string, TSchema>

// ── Origin variants (discriminated union) ───────────────────────────────

// A runtime manager that installs a toolchain at a pinned version. The runtime
// being acquired is implied by the manager (rustup→Rust, nvm/fnm→Node,
// uv→Python, go→Go). The pin source (rust-toolchain.toml, .nvmrc,
// .python-version) is implied by the manager. `runtime` is REQUIRED for
// polyglot managers (mise/asdf) that can install more than one language.
// `platforms` is OPTIONAL: when present, the installer downloads `asset`,
// verifies `integrity` (SRI), THEN runs the manager; when absent, the manager
// is installed via its own mechanism (e.g. nvm is a sourced script) and
// integrity is handled by that mechanism.
export const ManagerOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('manager'),
    // The manager binary/program name.
    manager: Type.Union([
      Type.Literal('rustup'),
      Type.Literal('nvm'),
      Type.Literal('fnm'),
      Type.Literal('uv'),
      Type.Literal('go'),
      Type.Literal('volta'),
      Type.Literal('mise'),
      Type.Literal('asdf'),
    ]),
    version: Type.String(),
    // REQUIRED for polyglot managers (mise/asdf); implied for single-runtime.
    runtime: Type.Optional(Type.String()),
    // Optional SRI-pinned manager binary/tarball (canonical 8 → { asset, integrity }).
    platforms: Type.Optional(Platforms),
  },
  { additionalProperties: false },
)

// `cargo install <crate>@<version> --locked`, verify `<binary> --version`.
// No prebuilt binaries → no SRI → `--locked` + version-verify is the integrity.
export const CargoOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('cargo'),
    crate: Type.String(),
    binary: Type.String(),
    version: Type.String(),
  },
  { additionalProperties: false },
)

export const NativeCandidateSchema = Type.Object(
  {
    version: Type.String(),
    published: Type.String(),
    platforms: Platforms,
  },
  { additionalProperties: false },
)

export const NativeOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('native'),
    repository: Type.Union([Type.Literal('claude'), Type.Literal('opencode')]),
    version: Type.String(),
    published: Type.Optional(Type.String()),
    platforms: Platforms,
    pending: Type.Optional(NativeCandidateSchema),
  },
  { additionalProperties: false },
)

// ONE platform-agnostic npm registry tarball plus a top-level `integrity`
// (SRI). Replaces the old `npm-tarball` origin + `packageManager` field.
export const NpmOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('npm'),
    version: Type.String(),
    integrity: Integrity,
  },
  { additionalProperties: false },
)

// A PyPI distribution. The consumer resolves the download URL itself via the
// PyPI JSON API (https://pypi.org/pypi/<name>/<version>/json) using the
// tool-data key as the package name, so no `repository`/`asset` field is
// needed here. PyPI serves more than one file per release (a wheel AND an
// sdist), so integrity is the inherited `checksums` map (filename → sha256
// hex), same mechanism gh-asset uses per platform — not a single top-level
// `integrity`, which assumes exactly one artifact per version like NpmOrigin.
export const PypiOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('pypi'),
    version: Type.String(),
  },
  { additionalProperties: false },
)

// GitHub release asset; `asset` is the filename in the platforms entry; URL =
// repo + tag + asset. The release tag is explicit because it is part of the
// integrity-bound download URL and cannot be safely inferred from `version`.
const ghAssetFields = {
  ...commonToolFields,
  ...advancedPlatformFields,
  origin: Type.Literal('gh-asset'),
  repository: Type.String(),
  archivePrefixes: Type.Optional(Type.Array(Type.String(), { minItems: 1 })),
  misePolicy: Type.Optional(MisePolicy),
  requiredBinaries: Type.Optional(Type.Array(Type.String(), { minItems: 1 })),
  version: Type.Optional(Type.String()),
  tag: Type.String(),
}

const ghAssetBase = Type.Object(ghAssetFields)

export const GhAssetOrigin = Type.Unsafe<
  Static<typeof ghAssetBase> &
    (
      | {
          archiveLayout?: never | undefined
          platforms: Static<typeof Platforms>
        }
      | {
          archiveLayout: 'preserve'
          platforms: Static<typeof PreservedPlatforms>
        }
    )
>(
  Type.Object(
    {
      ...ghAssetFields,
      platforms: PreservedPlatforms,
      archiveLayout: Type.Optional(Type.Literal('preserve')),
    },
    {
      additionalProperties: false,
      if: Type.Object({ archiveLayout: Type.Literal('preserve') }),
      else: Type.Object({
        platforms: Type.Record(
          Type.String(),
          Type.Object({ requiredFiles: Type.Optional(Type.Never()) }),
        ),
      }),
    },
  ),
)

// GitHub source archive — a tarball of a release tag. `tag` is the release tag.
export const GhArchiveOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('gh-archive'),
    repository: Type.String(),
    tag: Type.String(),
    version: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
)

export const GitSubmodule = Type.Object(
  {
    path: Type.String(),
    shallow: Type.Literal(true),
    sparse: Type.Array(Type.String(), { minItems: 1 }),
    verify: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
)

// `git clone` at a pinned sha; sha = integrity. A tag can be moved upstream, a
// commit sha cannot — the sha is what makes a moved tag detectable.
export const GitOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('git'),
    repository: Type.String(),
    ref: Type.String(),
    sha: Type.String(),
    submodule: Type.Optional(GitSubmodule),
    // The env var the installer reads for the clone URL (so the keel can
    // point the installer at its own verified clone).
    sourceEnvVar: Type.Optional(Type.String()),
    version: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
)

// nodejs.org dist tarball; `asset` is a URL or path relative to `distBaseUrl`.
export const NodeDistOrigin = Type.Object(
  {
    ...commonToolFields,
    ...advancedPlatformFields,
    origin: Type.Literal('node-dist'),
    platforms: Platforms,
    chromeVersionExclusions: Type.Optional(
      Type.Array(
        Type.Object(
          {
            version: Type.String({
              pattern: '^\\d+\\.\\d+\\.\\d+\\.\\d+-\\d+$',
            }),
            reason: Type.String({ pattern: '\\S' }),
          },
          { additionalProperties: false },
        ),
        { minItems: 1 },
      ),
    ),
    version: Type.Optional(Type.String()),
    // Base URL for relative `asset` paths; when `asset` is a full URL,
    // `distBaseUrl` is unused.
    distBaseUrl: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
)

// OS-supplied or operator-installed (git, cmake, ninja). The keel installs
// nothing, and `version` is a MINIMUM rather than an exact pin.
export const SystemOrigin = Type.Object(
  {
    ...commonToolFields,
    origin: Type.Literal('system'),
    version: Type.String(),
  },
  { additionalProperties: false },
)

// The discriminated union: every tool entry must match exactly one variant.
// `origin` is the discriminant; each variant's `additionalProperties: false`
// rejects fields that don't belong to that origin.
export const ToolEntry = Type.Union([
  ManagerOrigin,
  CargoOrigin,
  NpmOrigin,
  NativeOrigin,
  PypiOrigin,
  GhAssetOrigin,
  GhArchiveOrigin,
  GitOrigin,
  NodeDistOrigin,
  SystemOrigin,
])

// The single container shape every tool-data file uses:
// `{ $schema?, description?, extends?, tools: { <name>: ToolEntry } }`.
// Both external-tools.json (build/release + security-hook) and
// packages/cli/bundle-tools.json wrap their entries under `tools`; the
// `bundled` flag on an entry — not which file it lives in — marks a tool
// embedded into a built artifact.
export const ToolsConfig = Type.Object(
  {
    $schema: Type.Optional(Type.String()),
    description: Type.Optional(Type.String()),
    // Path to a base external-tools.json this one inherits from.
    extends: Type.Optional(Type.String()),
    tools: Type.Record(Type.String(), ToolEntry),
  },
  { additionalProperties: false },
)

export type ToolEntryType = Static<typeof ToolEntry>
export type ToolsConfigType = Static<typeof ToolsConfig>

// Re-export the origin-variant schemas + types for consumers that need to
// narrow on a specific origin (installers, updaters).
export type ManagerOriginType = Static<typeof ManagerOrigin>
export type CargoOriginType = Static<typeof CargoOrigin>
export type NpmOriginType = Static<typeof NpmOrigin>
export type PypiOriginType = Static<typeof PypiOrigin>
export type GhAssetOriginType = Static<typeof GhAssetOrigin>
export type GhArchiveOriginType = Static<typeof GhArchiveOrigin>
export type GitOriginType = Static<typeof GitOrigin>
export type NodeDistOriginType = Static<typeof NodeDistOrigin>
export type SystemOriginType = Static<typeof SystemOrigin>
export type CanonicalPlatformKeyType = Static<typeof CanonicalPlatformKey>

// Type guards for each origin variant — consumers switch on `origin` and
// narrow to the variant's required fields.
export function isManagerOrigin(t: ToolEntryType): t is ManagerOriginType {
  return t.origin === 'manager'
}
export function isCargoOrigin(t: ToolEntryType): t is CargoOriginType {
  return t.origin === 'cargo'
}
export function isNpmOrigin(t: ToolEntryType): t is NpmOriginType {
  return t.origin === 'npm'
}
export function isPypiOrigin(t: ToolEntryType): t is PypiOriginType {
  return t.origin === 'pypi'
}
export function isGhAssetOrigin(t: ToolEntryType): t is GhAssetOriginType {
  return t.origin === 'gh-asset'
}
export function isGhArchiveOrigin(t: ToolEntryType): t is GhArchiveOriginType {
  return t.origin === 'gh-archive'
}
export function isGitOrigin(t: ToolEntryType): t is GitOriginType {
  return t.origin === 'git'
}
export function isNodeDistOrigin(t: ToolEntryType): t is NodeDistOriginType {
  return t.origin === 'node-dist'
}
export function isSystemOrigin(t: ToolEntryType): t is SystemOriginType {
  return t.origin === 'system'
}

/**
 * Parse + validate a tool-data file (external-tools.json or bundle-tools.json).
 * Throws with a path-listed message on any shape violation.
 */
export function parseToolsConfig(data: unknown): ToolsConfigType {
  const parsed = parseSchema(ToolsConfig, data, 'external-tools')
  const placementIssues = collectMisePlacementIssues(parsed)
  if (placementIssues.length > 0) {
    const issue = placementIssues[0]!
    throw new Error(`${issue.path}: ${issue.message}`)
  }
  return parsed
}

export interface ValidationFailure {
  readonly path: string
  readonly message: string
}

function collectMisePlacementIssues(data: unknown): ValidationFailure[] {
  if (data === null || typeof data !== 'object') {
    return []
  }
  const tools = Reflect.get(data, 'tools')
  if (tools === null || typeof tools !== 'object') {
    return []
  }
  const issues: ValidationFailure[] = []
  for (const [name, entry] of Object.entries(tools)) {
    if (entry === null || typeof entry !== 'object') {
      continue
    }
    const carriesPolicy = 'misePolicy' in entry
    if (carriesPolicy && name !== 'mise') {
      issues.push({
        path: `/tools/${name}/misePolicy`,
        message: 'misePolicy is reserved for the mise tool entry',
      })
    }
    if (
      name === 'mise' &&
      (!carriesPolicy ||
        Reflect.get(entry, 'binaryName') !== 'mise' ||
        Reflect.get(entry, 'origin') !== 'gh-asset' ||
        Reflect.get(entry, 'repository') !== 'github:jdx/mise')
    ) {
      issues.push({
        path: '/tools/mise',
        message:
          'mise must use github:jdx/mise with the required safe locked policy',
      })
    }
  }
  return issues
}

/**
 * Non-throwing validation against the given schema. Returns the list of issues
 * empty when valid. Lets a caller (e.g. the keel check) report every file's
 * problems without aborting on the first.
 */
export function collectIssues(
  schema: TSchema,
  data: unknown,
): ValidationFailure[] {
  const result = validateSchema(
    schema,
    data,
    schema === ToolsConfig ? 'external-tools' : undefined,
  )
  if (result.ok) {
    return schema === ToolsConfig ? collectMisePlacementIssues(data) : []
  }
  return result.errors.map(issue => ({
    __proto__: null,
    // `path` is an array segment list (e.g. ['tools', 'sfw', 'version']);
    // render it as a dotted path for the report.
    path: issue.path.join('.') || '(root)',
    message: issue.message,
  }))
}
