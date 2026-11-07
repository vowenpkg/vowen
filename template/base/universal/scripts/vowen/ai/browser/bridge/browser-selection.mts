export function selectBrowserBridgeId(
  ids: unknown,
  options: {
    allowSoleFallback?: boolean | undefined
    preferredId?: string | undefined
  } = {},
): string {
  const preferredId = options.preferredId
  const validIds = Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  if (
    !Array.isArray(ids) ||
    validIds.length !== ids.length ||
    new Set(validIds).size !== validIds.length
  ) {
    throw browserSelectionError(
      'Connected browser IDs are invalid or duplicated.',
      [...new Set(validIds)],
    )
  }
  if (preferredId !== undefined) {
    if (validIds.includes(preferredId)) {
      return preferredId
    }
    if (options.allowSoleFallback && validIds.length === 1) {
      return validIds[0] as string
    }
    throw browserSelectionError(
      `Requested browser ${preferredId} is not connected.`,
      validIds,
    )
  }
  if (validIds.length === 1) {
    return validIds[0] as string
  }
  throw browserSelectionError(
    validIds.length === 0
      ? 'No connected browser is available.'
      : 'More than one browser is connected; choose one with --browser-id.',
    validIds,
  )
}

function browserSelectionError(message: string, choices: string[]): Error {
  const error = new Error(
    `${message} Choices: ${choices.join(', ') || 'none'}.`,
  )
  Object.assign(error, { code: 'KEEL_BROWSER_SELECTION_REQUIRED', choices })
  return error
}
