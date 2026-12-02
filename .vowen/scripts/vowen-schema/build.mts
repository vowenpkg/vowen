/*
 * @file Build/publish axes of the vowen config: repo shape plus the
 *   release source + artifact-kind enums shared by the primary `build` and each
 *   `secondaries[]` channel.
 *
 *   Two orthogonal axes describe a vowen repo:
 *
 *     layout  — package shape: solo vs mono.
 *     native  — native-binary supply-chain role: none / consumer /
 *               producer / both.
 *
 *   Per-language ports (e.g. ultrathink's cpp/go/rust/typescript ports of one
 *   spec) live in `lockstep.json` `lang-parity` rows, not here — the manifest is
 *   the source of truth for parity tracking.
 */

import { Type } from '@sinclair/typebox'

export const RepoSchema = Type.Object(
  {
    type: Type.Union([Type.Literal('solo'), Type.Literal('mono')], {
      description:
        'Package layout. `solo` = one `package.json` at root, no `packages/`. `mono` = pnpm workspaces under `packages/`.',
    }),
  },
  {
    description: 'Repo shape.',
    additionalProperties: false,
  },
)

// A publish channel's release source and artifact kind. Extracted so the
// primary `build` and each `secondaries[]` channel share the EXACT same enums.
export const BuildFromSchema = Type.Union(
  [
    Type.Literal('npm-registry'),
    Type.Literal('github-release'),
    Type.Literal('ghcr'),
    Type.Literal('crates-registry'),
    Type.Literal('go-registry'),
    Type.Literal('github-action'),
  ],
  {
    description:
      'Release source/target. `npm-registry` = published as an npm package. `github-release` = raw artifacts attached to a GitHub Release. `ghcr` = OCI artifacts published to GHCR. `crates-registry` = published as a Rust crate to crates.io. `go-registry` = the Go module ecosystem — published by pushing a semver tag; proxy.golang.org fetches it, pkg.go.dev indexes it (no registry upload/token). `github-action` = consumed as `owner/repo@<tag>` straight from the git tree; like `go-registry` it publishes by pushing a tag with no registry upload, and unlike every other value the COMMITTED build output is the artifact a consumer runs, so it must be rebuilt in the same change as its sources.',
  },
)

export const BuildTypeSchema = Type.Union(
  [
    Type.Literal('js'),
    Type.Literal('addon'),
    Type.Literal('binary'),
    Type.Literal('rust'),
    Type.Literal('go'),
  ],
  {
    description:
      'Artifact kind. `js` = plain JS package. `addon` = `.node` native addon. `binary` = a native binary (executable or wasm module — wasm is a binary format, so it lives here, not its own value). `rust` = a native Rust crate (single crate or a Cargo workspace of crates) published to crates.io — no JS build. `go` = a native Go module with no JS build (symmetric to `rust`).',
  },
)

export const BuildRuntimeSchema = Type.Union(
  [Type.Literal('node'), Type.Literal('bun'), Type.Literal('deno')],
  {
    description:
      'JS/TS execution runtime for a `type: js` repo — mirrors package.json `devEngines.runtime.name`. `node` (default, omit to get it) = the vowen standard: pnpm for deps, vitest for tests, node to run. `bun` = a Bun repo (bunfig.toml + bun.lock + `bun test`). `deno` = a Deno repo (deno.json + `deno test`). For any non-node runtime the sync relaxes its pnpm/vitest/node expectations and keeps the repo’s own toolchain intact. Ignored for native builds (`rust`/`go`/`addon`/`binary`).',
  },
)

export const BuildSchema = Type.Object(
  {
    from: BuildFromSchema,
    type: BuildTypeSchema,
    bundlesVendoredDeps: Type.Optional(
      Type.Boolean({
        description:
          'The build inlines its vendored dependencies into the published artifact, so the sync treats those deps as shipped rather than resolved at install. Read by commit-sync/utils.mts as a repo capability; declared here because a field the vowen reads but the schema rejects fails vowen-config-matches-schema in every member that sets it.',
      }),
    ),
    runtime: Type.Optional(BuildRuntimeSchema),
    coverageArtifacts: Type.Optional(
      Type.Array(
        Type.String({ pattern: '^(?!/)(?!.*\\\\)(?!.*(^|/)\\.\\.?(/|$)).+$' }),
        {
          description:
            'Relative build outputs that coverage can share across shards. The producer hashes every regular file and consumers require an exact source revision and inventory match. Omit to retain per-shard builds.',
          minItems: 1,
        },
      ),
    ),
  },
  {
    description:
      'How the repo is built + released. Drives publish-workflow requirements + CI breadth. `from: github-release` attaches raw artifacts to GitHub Releases; `from: ghcr` publishes OCI artifacts to GHCR; `from: npm-registry` + non-`js` type wraps prebuilt native bits; `type: js` is a plain package; `from: crates-registry` + `type: rust` is a native Rust crate.',
    additionalProperties: false,
  },
)

// A secondary publish channel — same `{ from, type }` shape as the primary
// `build`, using the identical enums.
export const SecondarySchema = Type.Object(
  {
    from: BuildFromSchema,
    type: BuildTypeSchema,
  },
  {
    description:
      'An additional publish channel beyond the primary `build`, e.g. `{from:npm-registry, type:addon}` for a `.node` addon shipped alongside a Rust crate.',
    additionalProperties: false,
  },
)
