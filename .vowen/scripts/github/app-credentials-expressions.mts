interface PayloadCredentialReference {
  context: string
  name: string
}

interface PayloadClientReference extends PayloadCredentialReference {
  context: 'dual' | 'dual-reversed' | 'secrets' | 'vars'
}

export function normalizePayloadExpression(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const scalar = value.trim()
  const quote = scalar.charCodeAt(0)
  if (quote !== 34 /* '"' */ && quote !== 39 /* "'" */) {
    return scalar
  }
  if (scalar.charCodeAt(scalar.length - 1) !== quote) {
    return scalar
  }
  return scalar.slice(1, -1)
}

export function parsePayloadCredentialReference(
  value: unknown,
): PayloadCredentialReference | undefined {
  const expression = normalizePayloadExpression(value)
  if (expression === undefined) {
    return undefined
  }
  const groups =
    /^['"]?\$\{\{\s*(?<context>secrets|vars)(?:\.(?<name>VOWEN_[A-Z0-9_]+_(?:APP_PRIVATE_KEY|CLIENT_ID))|\[\s*(?<quote>['"])(?<bracketName>VOWEN_[A-Z0-9_]+_(?:APP_PRIVATE_KEY|CLIENT_ID))\k<quote>\s*\])\s*\}\}['"]?$/u.exec(
      expression,
    )?.groups
  return groups
    ? {
        context: groups['context']!,
        name: (groups['name'] ?? groups['bracketName'])!,
      }
    : undefined
}

export function parsePayloadClientReference(
  value: unknown,
): PayloadClientReference | undefined {
  const direct = parsePayloadCredentialReference(value)
  if (direct) {
    return direct as PayloadClientReference
  }
  const expression = normalizePayloadExpression(value)
  if (expression === undefined) {
    return undefined
  }
  const groups =
    /^\$\{\{\s*(?<secret>(?:secrets|vars)(?:\.VOWEN_[A-Z0-9_]+_CLIENT_ID|\[\s*['"]VOWEN_[A-Z0-9_]+_CLIENT_ID['"]\s*\]))\s*\|\|\s*(?<variable>(?:secrets|vars)(?:\.VOWEN_[A-Z0-9_]+_CLIENT_ID|\[\s*['"]VOWEN_[A-Z0-9_]+_CLIENT_ID['"]\s*\]))\s*\}\}$/u.exec(
      expression,
    )?.groups
  if (!groups) {
    return undefined
  }
  const secret = parsePayloadCredentialReference(`\${{ ${groups['secret']} }}`)
  const variable = parsePayloadCredentialReference(
    `\${{ ${groups['variable']} }}`,
  )
  if (
    !secret ||
    !variable ||
    secret.context === variable.context ||
    secret.name !== variable.name
  ) {
    return undefined
  }
  return {
    context:
      secret.context === 'secrets' && variable.context === 'vars'
        ? 'dual'
        : 'dual-reversed',
    name: secret.name,
  }
}
