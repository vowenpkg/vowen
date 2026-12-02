export function parseSelection(value?: string) {
  const current = JSON.parse(value ?? '[]')
  if (
    !Array.isArray(current) ||
    current.some(item => typeof item !== 'string')
  ) {
    throw new Error('Invalid setup selection')
  }
  return current as string[]
}
