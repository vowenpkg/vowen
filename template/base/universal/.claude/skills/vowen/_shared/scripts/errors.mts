export function isError(value: unknown): value is Error {
  const isErrorBuiltin = (
    Error as ErrorConstructor & {
      isError?: ((candidate: unknown) => candidate is Error) | undefined
    }
  ).isError
  if (typeof isErrorBuiltin === 'function') {
    return isErrorBuiltin(value)
  }
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.prototype.toString.call(value) === '[object Error]'
  )
}

export function isSpawnError(value: unknown): value is Error & {
  code?: number | string | undefined
  errno?: number | string | undefined
  syscall?: string | undefined
  stdout?: string | Buffer | undefined
  stderr?: string | Buffer | undefined
} {
  if (!isError(value)) {
    return false
  }
  const error = value as Error & Record<string, unknown>
  return (
    (Object.hasOwn(error, 'code') && error.code !== undefined) ||
    (Object.hasOwn(error, 'errno') && error.errno !== undefined) ||
    (Object.hasOwn(error, 'syscall') && typeof error.syscall === 'string')
  )
}
