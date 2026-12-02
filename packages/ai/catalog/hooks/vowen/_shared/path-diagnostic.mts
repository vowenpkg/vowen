export function compactPathDiagnostic(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}
