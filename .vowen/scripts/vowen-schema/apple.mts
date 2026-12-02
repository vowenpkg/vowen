import { Type } from '@sinclair/typebox'

const APP_IDENTIFIER_PATTERN =
  '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'

export const DeveloperIdProfileSchema = Type.Object(
  {
    bundleIdentifier: Type.String({
      description:
        'Explicit macOS App ID used by the Developer ID provisioning profile.',
      maxLength: 255,
      pattern: APP_IDENTIFIER_PATTERN,
    }),
    keychainAccessGroupSuffixes: Type.Optional(
      Type.Array(
        Type.String({
          maxLength: 255,
          pattern: APP_IDENTIFIER_PATTERN,
        }),
        {
          description:
            'Team-relative keychain access groups the profile must authorize. Defaults to the bundle identifier.',
          minItems: 1,
          uniqueItems: true,
        },
      ),
    ),
  },
  {
    additionalProperties: false,
    description:
      'Developer ID provisioning profile used by a macOS app bundle with restricted entitlements.',
  },
)

export const AppleSchema = Type.Object(
  {
    developerIdProfile: Type.Optional(DeveloperIdProfileSchema),
  },
  {
    additionalProperties: false,
    description: 'Apple Developer signing configuration.',
  },
)
