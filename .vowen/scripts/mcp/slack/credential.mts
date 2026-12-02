import { credentialDefinition } from '../../auth/catalog.mts'
import { resolveCatalogCredential } from '../../auth/resolve.mts'
import type {
  CredentialResolution,
  CredentialResolveOptions,
} from '../../auth/resolve.mts'

export const SLACK_CREDENTIAL_DEFINITION_ID = 'slack-user-token'

const slackDefinition = credentialDefinition(SLACK_CREDENTIAL_DEFINITION_ID)

if (!slackDefinition?.environment) {
  throw new Error(
    'Slack credential definition is invalid. Where: credential catalog. Saw no environment mapping. Fix: declare the Slack environment source.',
  )
}

export const SLACK_TOKEN_ENV_VAR = slackDefinition.environment.name

export interface ReadTokenOptions extends CredentialResolveOptions {
  readonly resolve?:
    | ((
        definitionId: string,
        options: CredentialResolveOptions,
      ) => Promise<CredentialResolution>)
    | undefined
}

export async function resolveSlackUserToken(
  options: ReadTokenOptions = {},
): Promise<CredentialResolution> {
  const { resolve = resolveCatalogCredential, ...resolveOptions } = options
  return await resolve(SLACK_CREDENTIAL_DEFINITION_ID, resolveOptions)
}

export async function readSlackUserToken(
  options: ReadTokenOptions = {},
): Promise<string | undefined> {
  return (await resolveSlackUserToken(options)).value
}

export function missingTokenMessage(): string {
  return (
    `No selected Slack credential is available.\n` +
    `  Where: credential profile binding ${SLACK_CREDENTIAL_DEFINITION_ID}; environment source ${SLACK_TOKEN_ENV_VAR} applies only to that selected binding.\n` +
    `  Saw: no selected workspace-bound Slack user token.\n` +
    `  Fix: run pnpm run setup:credentials and select a Slack workspace and user identity.\n` +
    `  Hosted authentication covers read_thread and read_channel only. It does not provision a local token.\n`
  )
}
