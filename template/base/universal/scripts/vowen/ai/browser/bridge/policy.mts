export const SLACK_DEFAULT_WORKSPACE_SLUG = 'example-org'

export const BROWSER_BRIDGE_EXTENSION_ID = 'cejkjinmbjcelmoffbakbjninhhmjgfc'
export const ONE_PASSWORD_EXTENSION_ID = 'aeblfdkhhhdcdjpifhhbdiojplfjncoa'
export const ONE_PASSWORD_NATIVE_HOST = 'com.1password.1password'
export const BROWSER_BRIDGE_NATIVE_HOST = 'dev.vowen.vowen.browser_bridge'
export const BROWSER_BRIDGE_ALLOWED_ORIGINS = Object.freeze([
  'https://crates.io',
  'https://depot.dev',
  'https://developer.apple.com',
  'https://api.slack.com',
  'https://app.slack.com',
  'https://dash.readme.com',
  'https://fireworks.auth.us-west-2.amazoncognito.com',
  'https://github.com',
  'https://idmsa.apple.com',
  'https://api.refero.design',
  'https://app.notion.com',
  'https://refero.design',
  'https://mcp.sanity.io',
  'https://mcp.notion.com',
  'https://sanity.io',
  'https://slack.com',
  'https://sigil.app',
  'https://signin.depot.dev',
  'https://example.invalid',
  'https://socket.enterprise.slack.com',
  'https://example-org.slack.com',
  'https://www.sigil.app',
  'https://www.npmjs.com',
  'https://www.sanity.io',
])

export function isSlackMcpOAuthCallbackUrl(target: string): boolean {
  if (target.length > 8192) {
    return false
  }
  try {
    const url = new URL(target)
    const codes = url.searchParams.getAll('code')
    const states = url.searchParams.getAll('state')
    return (
      url.origin === 'http://localhost:3118' &&
      url.pathname === '/callback' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      codes.length === 1 &&
      codes[0] !== '' &&
      states.length === 1 &&
      states[0] !== '' &&
      !url.searchParams.has('error')
    )
  } catch {
    return false
  }
}

export function assertAllowedBrowserTarget(target: string): URL {
  const url = new URL(target)
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(
      `Browser bridge target is not allowed. Where: navigation URL. Saw: a non-HTTPS URL or embedded credentials; wanted an approved HTTPS service URL without credentials. Fix: remove credentials and use HTTPS.`,
    )
  }
  if (!BROWSER_BRIDGE_ALLOWED_ORIGINS.includes(url.origin)) {
    throw new Error(
      `Browser bridge target is not allowed. Where: ${url.origin}. Saw: an unapproved service origin; wanted ${BROWSER_BRIDGE_ALLOWED_ORIGINS.join(', ')}. Fix: add a reviewed fixed service adapter before using this origin.`,
    )
  }
  return url
}

export function redactBrowserUrl(raw: string): string {
  const url = assertAllowedBrowserTarget(raw)
  url.search = ''
  url.hash = ''
  const segments = url.pathname.split('/')
  if (
    (segments[1] === 'auth' || segments[1] === 'login') &&
    segments[2] === 'cli' &&
    segments[3]
  ) {
    segments[3] = '[redacted]'
    url.pathname = segments.join('/')
  }
  return url.href
}
