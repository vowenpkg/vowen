/*
 * @file Napi block of the vowen config: a native-addon member's
 *   declaration of WHICH napi `.node` targets it ships, optional runner
 *   overrides, a custom producer script, and an artifact file map. The
 *   canonical publish workflow derives its per-platform matrix from this via
 *   `.vowen/scripts/registry/napi-matrix.mts`, so no member hardcodes its
 *   own `targets.mts` (the drift that silently broke stuie's publish when that
 *   file moved). Present only in a native-addon member; an unset block means
 *   the repo has no per-platform matrix build and uses the single-runner path.
 */

import { Type } from '@sinclair/typebox'

import { NAPI_TARGETS } from '../util/napi-targets.mts'

export const NapiSchema = Type.Object(
  {
    platforms: Type.Array(
      Type.Union(NAPI_TARGETS.map(target => Type.Literal(target))),
      {
        description:
          'The napi targets this repo ships a .node addon for — the vowen-canonical NAPI_TARGETS (napi-rs vocabulary: -gnu/-musl/-msvc explicit, win32 not win). Drives the canonical CI build matrix; one build job per target.',
        minItems: 1,
      },
    ),
    runners: Type.Optional(
      Type.Record(Type.String(), Type.String(), {
        description:
          'Optional per-target GitHub Actions runner overrides (napi target → runner label), for a repo needing a non-default image (e.g. darwin-x64 pinned to a specific intel-mac runner). Targets without an override use the vowen default runner.',
      }),
    ),
    artifactFiles: Type.Optional(
      Type.Record(
        Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9._+-]*\\.node$' }),
        Type.String({ minLength: 1 }),
        {
          additionalProperties: false,
          description:
            'Optional native artifact file map (source filename → package-relative destination). Destinations may use {target} and {platformId} tokens.',
          minProperties: 1,
        },
      ),
    ),
    buildScript: Type.Optional(
      Type.String({
        pattern: '^scripts/repo/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\\.mts$',
        description:
          'Optional custom native producer script, relative to the repository root. It receives the NAPI target and a fixed output directory.',
      }),
    ),
  },
  {
    additionalProperties: false,
    description:
      'Native napi .node addon distribution: platform targets, optional runner overrides, custom producer, and artifact file destinations. Drives the canonical per-platform build matrix.',
  },
)
