import { parseArgs } from 'node:util'

export interface TrustedPublisherMigrationArgs {
  apply: boolean
  from: string
  name: string
  to: string
}

function parseTrustedPublisherMigrationArgs(
  argv: readonly string[],
  identity: 'crate' | 'package',
): TrustedPublisherMigrationArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      apply: { type: 'boolean' },
      from: { type: 'string' },
      [identity]: { type: 'string' },
      to: { type: 'string' },
    },
    allowPositionals: false,
    strict: true,
  })
  const name = values[identity]
  if (
    typeof name !== 'string' ||
    typeof values.from !== 'string' ||
    typeof values.to !== 'string'
  ) {
    throw new Error(`Specify --${identity}, --from and --to`)
  }
  return {
    apply: values.apply === true,
    from: values.from,
    name,
    to: values.to,
  }
}

export function parseCargoTrustedPublisherMigrationArgs(
  argv: readonly string[],
): TrustedPublisherMigrationArgs {
  return parseTrustedPublisherMigrationArgs(argv, 'crate')
}

export function parseNpmTrustedPublisherMigrationArgs(
  argv: readonly string[],
): TrustedPublisherMigrationArgs {
  return parseTrustedPublisherMigrationArgs(argv, 'package')
}
