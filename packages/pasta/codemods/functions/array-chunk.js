// MIT licensed.
function arrayChunk(array, size = 2) {
  if (!Number.isSafeInteger(size) || size <= 0)
    throw new RangeError('Chunk size must be a positive integer')
  const result = []
  for (let index = 0; index < array.length; index += size)
    result.push(array.slice(index, index + size))
  return result
}
