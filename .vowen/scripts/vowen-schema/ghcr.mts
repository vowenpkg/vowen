import { Type } from '@sinclair/typebox'

export const GhcrSchema = Type.Object(
  {
    enabled: Type.Optional(
      Type.Boolean({
        description:
          'Enable GHCR artifacts and images for this repo. Required as true when a build channel uses `ghcr`.',
      }),
    ),
    registry: Type.String({
      pattern: '^ghcr\\.io/[a-z0-9][a-z0-9-]*$',
      description:
        'GHCR owner namespace, for example `ghcr.io/example-org`. The repo name is appended to form its package path.',
    }),
    visibility: Type.Optional(
      Type.Union([Type.Literal('private'), Type.Literal('public')]),
    ),
  },
  {
    description:
      'GHCR package settings for OCI artifacts and container images. `visibility` applies to packages created from this repo.',
    additionalProperties: false,
  },
)
