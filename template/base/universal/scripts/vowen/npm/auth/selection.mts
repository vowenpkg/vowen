import { rememberVerifiedNpmBrowserSelection } from '../browser/selection.mts'

export async function saveExplicitNpmBrowserSelection(config: {
  browserId: string | undefined
  account: string | undefined
  verified: boolean
  browserTaskStarted: boolean
  browserTaskFinished: boolean
  browserAccount: string | undefined
}): Promise<void> {
  await rememberVerifiedNpmBrowserSelection(config)
}
