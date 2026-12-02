import { rememberVerifiedNpmBrowserSelection } from '../browser/selection.mts'

export async function saveExplicitNpmBrowserSelection(config: {
  account: string | undefined
  browserAccount: string | undefined
  browserId: string | undefined
  browserTaskFinished: boolean
  browserTaskStarted: boolean
  verified: boolean
}): Promise<void> {
  await rememberVerifiedNpmBrowserSelection(config)
}
