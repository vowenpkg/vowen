export type JsonFormatting = {
  readonly indent: number | string
  readonly newline: string
}

export function getDefaultFormatting(): JsonFormatting {
  return { indent: 2, newline: '\n' }
}

export function stringifyWithFormatting(
  value: unknown,
  formatting: JsonFormatting = getDefaultFormatting(),
): string {
  return `${JSON.stringify(value, undefined, formatting.indent)}\n`.replace(
    /\n/g,
    () => formatting.newline,
  )
}
