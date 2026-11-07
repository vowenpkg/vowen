/*
 * @file TypeBox schema for the per-keel-repo keel config consumed
 *   by `commit-cascade`. The config lives at
 *   `.config/repo/keel.json` (the segregated member surface —
 *   see `findKeelConfig` in `paths.mts`). Each keel repo
 *   (keel-lib, keel-cli, ultrathink, …) ships this config declaring its
 *   `layout` + `native` axes plus any per-repo opt-ins. The runner reads it to
 *   decide which optional files the repo is expected to ship and which it must
 *   not ship. Source-of-truth flow:
 *
 *   - This TypeBox source → `Static<typeof KeelConfigSchema>` for
 *     typed reads in the runner.
 *   - `keel-emit-schema.mts` writes
 *     `.config/repo/keel-schema.json` (draft 2020-12) next to the
 *     per-repo config.
 *   - The per-repo config references the JSON Schema via its `$schema` field for
 *     IDE autocompletion. Byte-identical across the keel via
 *     commit-cascade's IDENTICAL_FILES.
 */

import { Type } from 'typebox'

import { AppleSchema } from './vowen-schema/apple.mts'
import {
  BuildSchema,
  RepoSchema,
  SecondarySchema,
} from './vowen-schema/build.mts'
import { BuildStubsSchema } from './vowen-schema/build-stubs.mts'
import { CapabilitiesSchema } from './vowen-schema/capabilities.mts'
import {
  ClaudeSchema,
  GithubSchema,
  WorkflowsSchema,
  WorkspaceSchema,
} from './vowen-schema/ci.mts'
import { DesignSchema } from './vowen-schema/design.mts'
import { DockerSchema } from './vowen-schema/docker.mts'
import { DocsSchema } from './vowen-schema/docs.mts'
import { GhcrSchema } from './vowen-schema/ghcr.mts'
import { NapiSchema } from './vowen-schema/napi.mts'
import { CredentialsSchema } from './vowen-schema/credentials.mts'
import {
  PathsAllowlistEntrySchema,
  ReleaseSchema,
} from './vowen-schema/policy.mts'
import {
  CoverageSchema,
  CoverSchema,
  VitestSchema,
} from './vowen-schema/testing.mts'
import {
  AiSchema,
  HooksSchema,
  LintSchema,
  LockstepSchema,
  ScriptsSchema,
  ViteSchema,
} from './vowen-schema/tooling.mts'

import type { Static } from 'typebox'

// ---------------------------------------------------------------------------
// Top-level config.
// ---------------------------------------------------------------------------

export const KeelConfigSchema = Type.Object(
  {
    $schema: Type.Optional(
      Type.String({
        description:
          'JSON Schema reference for editor autocompletion. Conventionally `./keel-schema.json` — both the config and its schema live side-by-side in `.config/`.',
      }),
    ),
    schemaVersion: Type.Literal(1, {
      description:
        'Schema version. Bump on breaking changes; readers gate on it.',
    }),
    repoName: Type.String({
      pattern: '^[a-z0-9][a-z0-9-]*$',
      description:
        'Canonical repo basename (e.g. `keel-lib`, `ultrathink`). Used for shape-independent exemptions like the oxlint `keel-lib` carve-out.',
    }),
    repo: RepoSchema,
    build: BuildSchema,
    secondaries: Type.Optional(
      Type.Array(SecondarySchema, {
        description:
          'Additional publish channels beyond the primary `build` — e.g. a Rust crate (crates-registry/rust) that also ships a `.node` addon to npm carries `{from:npm-registry, type:addon}`. Each channel gets its own publish workflow.',
      }),
    ),
    ai: Type.Optional(AiSchema),
    credentials: Type.Optional(CredentialsSchema),
    apple: Type.Optional(AppleSchema),
    buildStubs: Type.Optional(BuildStubsSchema),
    capabilities: Type.Optional(CapabilitiesSchema),
    claude: Type.Optional(ClaudeSchema),
    cover: Type.Optional(CoverSchema),
    coverage: Type.Optional(CoverageSchema),
    design: Type.Optional(DesignSchema),
    docker: Type.Optional(DockerSchema),
    docs: Type.Optional(DocsSchema),
    github: Type.Optional(GithubSchema),
    ghcr: Type.Optional(GhcrSchema),
    hooks: Type.Optional(HooksSchema),
    lint: Type.Optional(LintSchema),
    lockstep: Type.Optional(LockstepSchema),
    napi: Type.Optional(NapiSchema),
    pathsAllowlist: Type.Optional(
      Type.Array(PathsAllowlistEntrySchema, {
        description:
          'Exemptions for the path-hygiene gate (scripts/vowen/check/paths-are-canonical.mts). Each entry needs a `reason`; prefer narrow entries (rule + file + snippet_hash + pattern) over blanket file-level exempts.',
      }),
    ),
    release: Type.Optional(ReleaseSchema),
    scripts: Type.Optional(ScriptsSchema),
    vite: Type.Optional(ViteSchema),
    vitest: Type.Optional(VitestSchema),
    workflows: Type.Optional(WorkflowsSchema),
    workspace: Type.Optional(WorkspaceSchema),
  },
  {
    description:
      'Per-repo keel config, at `.config/repo/keel.json` (the segregated member surface).',
  },
)

export type KeelConfig = Static<typeof KeelConfigSchema>
export type Capabilities = Static<typeof CapabilitiesSchema>
export type Repo = Static<typeof RepoSchema>
export type BuildConfig = Static<typeof BuildSchema>
export type Secondary = Static<typeof SecondarySchema>
export type Vite = Static<typeof ViteSchema>
export type Vitest = Static<typeof VitestSchema>
export type Coverage = Static<typeof CoverageSchema>
