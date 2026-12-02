import { Type } from '@sinclair/typebox'
import type { TSchema } from '@sinclair/typebox'

// ── Platform model ──────────────────────────────────────────────────────

// The canonical 8 platform keys: OS + arch + libc (Linux has glibc vs musl
// variants). The installer detects the runner's canonical platform (including
// libc via detect-libc for Linux) and indexes `platforms` directly — no
// `platformMap` indirection. The dist's native naming lives in each entry's
// `asset` value (the per-platform customization).
export const CanonicalPlatformKey = Type.Union([
  Type.Literal('darwin-arm64'),
  Type.Literal('darwin-x64'),
  Type.Literal('linux-arm64'),
  Type.Literal('linux-arm64-musl'),
  Type.Literal('linux-x64'),
  Type.Literal('linux-x64-musl'),
  Type.Literal('win32-x64'),
  Type.Literal('win32-arm64'),
])

// One platform's downloadable artifact + its SRI integrity (sha512-…/sha256-…)
// plus optional provenance fields that make the sha256 handoff auditable.
// `asset` is the URL (for `node-dist`) or filename (for `gh-asset`).
// `source`/`binary` cover the odd case where a platform installs from an npm
// tarball run through system Node rather than a native release asset (e.g.
// pnpm's darwin-x64, which upstream stopped shipping as a SEA binary): `source`
// names the registry the tarball is fetched from, `binary` the path to run
// inside it.

// Integrity with optional provenance. String form (backward compat — existing
// entries unchanged): `"sha256-abc…"` or `"sha512-…"`. Object form (provenance
// — for new SRI-pinned entries like Go/rustup): `{ value, src?, date? }` — the
// hash + the URL it was fetched from + the ISO date it was pinned. The
// installer: if `integrity` is a string, verify directly; if an object, verify
// `integrity.value` and record `src` + `date` for audit.
export const IntegrityWithProvenance = Type.Object(
  {
    value: Type.String(),
    src: Type.Optional(Type.String()),
    date: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
)
export const Integrity = Type.Union([Type.String(), IntegrityWithProvenance])

export const PlatformEntry = Type.Object(
  {
    asset: Type.String(),
    integrity: Integrity,
    source: Type.Optional(Type.String()),
    binary: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
)

// A platforms map keyed by the canonical 8. Every key must be one of the
// canonical set; an unrecognized key (e.g. a stale `win-x64` instead of
// `win32-x64`) is a hard error. Implemented as a Type.Object with explicit
// optional properties (rather than Type.Record with a literal-key union)
// because the vowen's validateSchema handles object properties +
// additionalProperties: false reliably, but not Record with a union-of-literals
// key type.
function platformProperties<T extends TSchema>(entry: T) {
  const properties = {
    __proto__: null,
    'darwin-arm64': Type.Optional(entry),
    'darwin-x64': Type.Optional(entry),
    'linux-arm64': Type.Optional(entry),
    'linux-arm64-musl': Type.Optional(entry),
    'linux-x64': Type.Optional(entry),
    'linux-x64-musl': Type.Optional(entry),
    'win32-x64': Type.Optional(entry),
    'win32-arm64': Type.Optional(entry),
  }
  return properties as Omit<typeof properties, '__proto__'>
}

export const Platforms = Type.Object(platformProperties(PlatformEntry), {
  additionalProperties: false,
})

export const PreservedPlatformEntry = Type.Object(
  {
    ...PlatformEntry.properties,
    requiredFiles: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        uniqueItems: true,
      }),
    ),
  },
  { additionalProperties: false },
)

export const PreservedPlatforms = Type.Object(
  platformProperties(PreservedPlatformEntry),
  {
    additionalProperties: false,
  },
)

export const MisePolicy = Type.Object(
  {
    autoInstall: Type.Literal(false),
    autoUpdate: Type.Literal(false),
    execAutoInstall: Type.Literal(false),
    idiomaticVersionFileEnableTools: Type.Tuple([
      Type.Literal('node'),
      Type.Literal('rust'),
      Type.Literal('go'),
    ]),
    locked: Type.Literal(true),
    notFoundAutoInstall: Type.Literal(false),
    notFoundSystemFallback: Type.Literal(false),
    paranoid: Type.Literal(true),
    registryFloating: Type.Literal(false),
    safe: Type.Literal(true),
    useVersionsHost: Type.Literal(false),
    useVersionsHostTrack: Type.Literal(false),
  },
  { additionalProperties: false },
)

// ── Shared sub-schemas ──────────────────────────────────────────────────

// A dated soak-bypass: a freshly-published pin rides this until its 7-day
// minimumReleaseAge window clears. `version` is the pinned release, `published`
// the upstream release date, `removable` the date the soak clears (after which
// the bypass auto-disarms and this block should be dropped on the next bump).
export const SoakBypass = Type.Object(
  {
    version: Type.String(),
    published: Type.String(),
    removable: Type.String(),
  },
  { additionalProperties: false },
)

// An npm-package reference for a tool whose primary artifact is a binary but
// that also publishes an npm flavor (e.g. sfw).
export const NpmRef = Type.Object(
  {
    package: Type.Optional(Type.String()),
    version: Type.String(),
  },
  { additionalProperties: false },
)

// One checksum-map value. Either a bare hex sha256 (bundle-tools.json's
// filename → hash) or an `{ asset, sha256 }` object (external-tools.json's
// platform → artifact). Both shapes exist across the vowen.
export const ChecksumValue = Type.Union([
  Type.String(),
  Type.Object(
    {
      asset: Type.String(),
      sha256: Type.String(),
    },
    { additionalProperties: false },
  ),
])
