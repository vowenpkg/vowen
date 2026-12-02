/*
 * @file Docs block of the vowen config: the per-repo opt-in for the
 *   vowen doc generators. `docs/api.md` (`.vowen/scripts/gen/api-md.mts`) and
 *   the root `llms.txt` (`.vowen/scripts/gen/llms-txt.mts`) are export-driven,
 *   so they only make sense in a repo that publishes an export surface. Opt-in
 *   is explicit rather than inferred from an existing file: several members
 *   already ship an `api.md` written by a different generator, and inferring
 *   consent from its presence would let a sync overwrite it.
 */

import { Type } from '@sinclair/typebox'

export const DocsSchema = Type.Object(
  {
    surfaces: Type.Optional(
      Type.Array(
        Type.Object(
          {
            kind: Type.Union([
              Type.Literal('api'),
              Type.Literal('commands'),
              Type.Literal('service'),
              Type.Literal('guide'),
              Type.Literal('action'),
              Type.Literal('workflows'),
            ]),
            hub: Type.String({ pattern: '^(https://|docs/)' }),
            sources: Type.Optional(Type.Array(Type.String())),
            generate: Type.Optional(Type.String()),
            check: Type.Optional(Type.String()),
          },
          { additionalProperties: false },
        ),
      ),
    ),
    apiMd: Type.Optional(
      Type.Boolean({
        description:
          'Generate `docs/api.md` from the package.json `exports` map via `.vowen/scripts/gen/api-md.mts`. Off unless set to true.',
      }),
    ),
    llmsTxt: Type.Optional(
      Type.Boolean({
        description:
          'Generate the root `llms.txt` export index from the package.json `exports` map via `.vowen/scripts/gen/llms-txt.mts`. Off unless set to true.',
      }),
    ),
  },
  {
    additionalProperties: false,
    description:
      'Per-repo public documentation surfaces and opt-ins for vowen doc generators. Surface hubs can be local under docs/ or hosted URLs. Existing apiMd and llmsTxt options keep their export-index behavior.',
  },
)
