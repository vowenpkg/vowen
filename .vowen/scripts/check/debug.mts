import process from 'node:process'

export function debugNs(namespaces: string, ...args: unknown[]): void {
  const configured = process.env['SOCKET_DEBUG']
  const normalized = configured?.trim().toLowerCase()
  if (
    !configured ||
    normalized === '0' ||
    normalized === 'false' ||
    normalized === 'no' ||
    !namespaceMatches(configured, namespaces)
  ) {
    return
  }
  const text = args[0]
  if (typeof text !== 'string') {
    console.info(...args)
    return
  }
  const stack = new Error().stack?.split('\n')[2]?.trim()
  const caller = stack?.match(/^at (?:async )?(.*?) \(/)?.[1] ?? 'anonymous'
  const prefixedText = text
    .split('\n')
    .map((line, index) =>
      index === 0 ? `[DEBUG] ${caller} ▸ ${line}` : `              ${line}`,
    )
    .join('\n')
  console.info(prefixedText, ...args.slice(1))
}

function namespaceMatches(filter: string, namespace: string): boolean {
  if (namespace === '' || namespace === '*') {
    return true
  }
  const patterns = filter.trim().replace(/\s+/g, ',').split(',').filter(Boolean)
  const includes = patterns.filter(pattern => !pattern.startsWith('-'))
  const excludes = patterns
    .filter(pattern => pattern.startsWith('-'))
    .map(pattern => pattern.slice(1))
  const matches = (pattern: string) => {
    const expression = new RegExp(
      `^${pattern.split('*').map(escapeRegExp).join('.*?')}$`,
    )
    return expression.test(namespace)
  }
  return (!includes.length || includes.some(matches)) && !excludes.some(matches)
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
}
