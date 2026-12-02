export function toneReceiptContainsDraft(
  receipt: unknown,
  draft: string,
): boolean {
  return draft.length > 0 && JSON.stringify(receipt).includes(draft)
}
