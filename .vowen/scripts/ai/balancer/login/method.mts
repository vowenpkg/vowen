export const LOGIN_METHOD_CAPABILITIES = {
  browser: { kind: 'browser-key', priority: 3 },
  'chatgpt-browser': { kind: 'oauth', priority: 0 },
  'chatgpt-headless': { kind: 'oauth', priority: 1 },
  device: { kind: 'oauth', priority: 2 },
  key: { kind: 'key', priority: 4 },
} as const

export function resolveLoginMethod(
  methods: readonly string[],
  options: { requestedMethod?: string | undefined } = {},
): string {
  const { requestedMethod } = options
  if (requestedMethod !== undefined) {
    if (
      !methods.includes(requestedMethod) ||
      !Object.hasOwn(LOGIN_METHOD_CAPABILITIES, requestedMethod)
    ) {
      throw new Error('Unsupported login method for this provider.')
    }
    return requestedMethod
  }
  let preferred: string | undefined
  let priority = Number.POSITIVE_INFINITY
  for (const method of methods) {
    const capability =
      LOGIN_METHOD_CAPABILITIES[
        method as keyof typeof LOGIN_METHOD_CAPABILITIES
      ]
    if (!Object.hasOwn(LOGIN_METHOD_CAPABILITIES, method) || !capability) {
      throw new Error('Unsupported login method for this provider.')
    }
    if (capability.priority < priority) {
      preferred = method
      priority = capability.priority
    }
  }
  if (!preferred) {
    throw new Error('Unsupported login method for this provider.')
  }
  return preferred
}
