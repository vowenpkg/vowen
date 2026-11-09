export function errorMessage(value: unknown): string {
  if (value instanceof Error) {
    const messages: string[] = []
    let current: unknown = value
    while (current instanceof Error) {
      if (current.message) {
        messages.push(current.message)
      }
      current = current.cause
    }
    return messages.join(': ') || 'Unknown error'
  }
  if (value === null || value === undefined) {
    return 'Unknown error'
  }
  const message = String(value)
  return message === '' || message === '[object Object]'
    ? 'Unknown error'
    : message
}
