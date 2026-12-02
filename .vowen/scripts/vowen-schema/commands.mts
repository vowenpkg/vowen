import { Type } from '@sinclair/typebox'

export const CommandGroupsSchema = Type.Record(
  Type.String({ pattern: '^[a-z][a-z0-9-]*$' }),
  Type.Object(
    {
      commands: Type.Object(
        {
          check: Type.String({ pattern: '^[a-z][a-z0-9:-]*$' }),
          fix: Type.String({ pattern: '^[a-z][a-z0-9:-]*$' }),
          test: Type.String({ pattern: '^[a-z][a-z0-9:-]*$' }),
          update: Type.String({ pattern: '^[a-z][a-z0-9:-]*$' }),
        },
        { additionalProperties: false },
      ),
      tests: Type.Array(
        Type.String({
          pattern: '^test/[^\\\\]+\\.(test|spec)\\.[cm]?[jt]sx?$',
        }),
        { minItems: 1 },
      ),
      requires: Type.Optional(
        Type.Array(
          Type.Union([
            Type.Literal('cargo'),
            Type.Literal('cpp'),
            Type.Literal('go'),
            Type.Literal('swift'),
          ]),
        ),
      ),
    },
    { additionalProperties: false },
  ),
)
