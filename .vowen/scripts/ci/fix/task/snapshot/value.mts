export function readCiFixSnapshotRecord(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw createCiFixSnapshotError(
      label,
      'not a plain object',
      'a plain data object',
    )
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw createCiFixSnapshotError(
      label,
      'unexpected prototype',
      'a plain object',
    )
  }
  const result: Record<string, unknown> = {}
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      throw createCiFixSnapshotError(
        label,
        'symbol property found',
        'string-keyed data fields',
      )
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !('value' in descriptor)
    ) {
      throw createCiFixSnapshotError(
        label,
        'accessor or hidden property found',
        'enumerable data fields',
      )
    }
    Object.defineProperty(result, key, {
      value: descriptor.value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return result
}

export function readCiFixSnapshotArray(
  value: unknown,
  label: string,
): unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    throw createCiFixSnapshotError(label, 'not a plain array', 'a plain array')
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length')
  if (
    lengthDescriptor === undefined ||
    typeof lengthDescriptor.value !== 'number' ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > 256
  ) {
    throw createCiFixSnapshotError(
      label,
      'invalid array length',
      'an array with at most 256 entries',
    )
  }
  const length = lengthDescriptor.value
  if (Reflect.ownKeys(value).length !== length + 1) {
    throw createCiFixSnapshotError(
      label,
      'sparse or extended array',
      'a dense array without extra properties',
    )
  }
  const result: unknown[] = []
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !('value' in descriptor)
    ) {
      throw createCiFixSnapshotError(
        label,
        'sparse or accessor array entry',
        'dense data entries',
      )
    }
    result.push(descriptor.value)
  }
  return result
}

export function parseCiFixSnapshotArray<T>(
  value: unknown,
  limit: number,
  label: string,
  parseItem: (item: unknown) => T,
): T[] {
  const values = readCiFixSnapshotArray(value, label)
  if (values.length > limit) {
    throw createCiFixSnapshotError(
      label,
      `contains more than ${limit} entries`,
      `at most ${limit} entries`,
    )
  }
  return values.map(parseItem)
}

export function getCiFixSnapshotArrayEntry<T>(
  values: T[],
  index: number,
  label: string,
): T {
  const value = values[index]
  if (value === undefined) {
    throw createCiFixSnapshotError(
      label,
      'missing array entry',
      'a dense array',
    )
  }
  return value
}

export function requireCiFixSnapshotTaskReference<
  T extends {
    readonly identity: { readonly taskId: string; readonly generation: number }
  },
>(tasks: T[], taskId: string, generation: number, label: string): void {
  if (
    !tasks.some(
      task =>
        task.identity.taskId === taskId &&
        task.identity.generation === generation,
    )
  ) {
    throw createCiFixSnapshotError(
      label,
      'task generation is missing',
      'a matching taskId and generation',
    )
  }
}

export function requireCiFixSnapshotKeys(
  record: Record<string, unknown>,
  keys: string[],
  label: string,
): void {
  const actual = Object.keys(record)
  if (
    actual.length !== keys.length ||
    keys.some(key => !Object.hasOwn(record, key))
  ) {
    throw createCiFixSnapshotError(
      label,
      'unexpected or missing fields',
      `exact fields: ${keys.join(', ')}`,
    )
  }
}

export function parseCiFixSnapshotString(
  value: unknown,
  label: string,
): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value !== value.trim() ||
    new TextEncoder().encode(value).length > 256
  ) {
    throw createCiFixSnapshotError(
      label,
      'empty, oversized, or non-string value',
      'a nonempty trimmed string of at most 256 UTF-8 bytes',
    )
  }
  return value
}

export function parseCiFixSnapshotPositiveInteger(
  value: unknown,
  label: string,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw createCiFixSnapshotError(
      label,
      'not a positive safe integer',
      'a positive safe integer',
    )
  }
  return value
}

export function parseCiFixSnapshotNonnegativeInteger(
  value: unknown,
  label: string,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw createCiFixSnapshotError(
      label,
      'not a nonnegative safe integer',
      'a nonnegative safe integer',
    )
  }
  return value
}

export function parseCiFixSnapshotGitSha(
  value: unknown,
  label: string,
): string {
  const sha = parseCiFixSnapshotString(value, label)
  // Git SHA-1 and SHA-256 references contain exactly 40 or 64 hexadecimal digits.
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha)) {
    throw createCiFixSnapshotError(
      label,
      'invalid Git SHA',
      'a 40- or 64-digit lowercase hexadecimal SHA',
    )
  }
  return sha
}

export function parseCiFixSnapshotSha256Digest(
  value: unknown,
  label: string,
): string {
  const digest = parseCiFixSnapshotString(value, label)
  // Request and artifact digests use an explicit SHA-256 label and 64 hex digits.
  if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    throw createCiFixSnapshotError(
      label,
      'invalid SHA-256 digest',
      'sha256 followed by 64 lowercase hexadecimal digits',
    )
  }
  return digest
}

export function createCiFixSnapshotError(
  where: string,
  saw: string,
  wanted: string,
): TypeError {
  return new TypeError(
    `CI fix snapshot invalid. Where: ${where}. Saw: ${saw}; wanted: ${wanted}. Fix: provide a valid aggregate snapshot.`,
  )
}
