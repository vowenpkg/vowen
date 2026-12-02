import { buildUserAgent } from '../runtime-util.mts'

export const VOWEN_CLIENT_NAME = 'vowen-pack'
export const VOWEN_RELEASE = '1.0.18'

let cachedUserAgent: string | undefined

export function vowenUserAgent(): string {
  if (cachedUserAgent === undefined) {
    cachedUserAgent = buildUserAgent({
      name: VOWEN_CLIENT_NAME,
      version: VOWEN_RELEASE,
    })
  }
  return cachedUserAgent
}
