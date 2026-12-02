export type Corroboration = Readonly<Record<string, boolean>>

export function hasCorroboration(
  sources: readonly string[],
  evidence: Corroboration,
): boolean {
  return sources.some(source => evidence[source] === true)
}
