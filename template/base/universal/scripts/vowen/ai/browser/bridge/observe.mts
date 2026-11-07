import { redactBrowserUrl } from './policy.mts'

export interface BrowserObservation {
  authenticated: boolean
  documentId: string
  revision: number
  url: string
}

export function sanitizeBrowserObservation(value: {
  authenticated: unknown
  documentId: unknown
  revision: unknown
  url: unknown
}): BrowserObservation {
  if (
    typeof value.authenticated !== 'boolean' ||
    typeof value.documentId !== 'string' ||
    !Number.isSafeInteger(value.revision) ||
    typeof value.url !== 'string'
  ) {
    throw new Error('browser observation is invalid')
  }
  return {
    authenticated: value.authenticated,
    documentId: value.documentId.slice(0, 128),
    revision: value.revision as number,
    url: redactBrowserUrl(value.url),
  }
}
