import { CI_SECRET_NAMES } from './ci/catalog.mts'

export const GITHUB_APP_CLIENT_ID_NAMES: readonly string[] =
  CI_SECRET_NAMES.filter(
    name => name.startsWith('VOWEN_') && name.endsWith('_CLIENT_ID'),
  )

export const GITHUB_APP_SLUGS = {
  pr: 'socket-pr-bot',
  release: 'socket-release-bot',
} as const
