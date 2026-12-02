import { Type } from '@sinclair/typebox'

/**
 * The credentials section: which secret managers resolve the repo's
 * credentials, in fallback order. Defaults to 1Password.
 */
export const CredentialsSchema = Type.Object({
  secretResolvers: Type.Optional(
    Type.Array(
      Type.Union([
        Type.Literal('one-password'),
        Type.Literal('bitwarden'),
        Type.Literal('vault'),
        Type.Literal('aws-secrets-manager'),
      ]),
      {
        description:
          'Ordered secret-manager resolvers for credential discovery. Default: ["one-password"]. Each resolver fails closed: an unresolvable reference errors rather than passing through.',
      },
    ),
  ),
})
