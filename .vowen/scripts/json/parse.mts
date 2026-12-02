const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
export function parseJsonStrict<T = unknown>(
  text: string,
  options: { allowPrototype?: boolean; maxSize?: number } = {},
): T {
  if (new TextEncoder().encode(text).length > (options.maxSize ?? 10_485_760)) {
    throw new Error('JSON string exceeds maximum size limit')
  }
  try {
    return JSON.parse(
      text,
      options.allowPrototype
        ? undefined
        : (key, value) => {
            if (DANGEROUS_KEYS.has(key)) {
              throw new Error(
                'JSON contains potentially malicious prototype pollution keys',
              )
            }
            return value
          },
    ) as T
  } catch (error) {
    throw new Error(`Failed to parse JSON: ${error}`)
  }
}
