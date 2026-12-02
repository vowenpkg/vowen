export interface EnvAsStringOptions {
  defaultValue?: string
  trim?: boolean
}

export function envAsString(
  value: unknown,
  options?: EnvAsStringOptions,
): string {
  const { defaultValue = '', trim = true } = options ?? {}
  const result = String(value ?? defaultValue)
  return trim ? result.trim() : result
}
