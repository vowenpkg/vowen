export function readerError(
  code: string,
  detail: string,
): Error & { code: string } {
  return Object.assign(
    new Error(
      `Bounded reader failed. Where: ${detail}. Fix: check the reader inputs and provider configuration.`,
    ),
    { code },
  )
}
