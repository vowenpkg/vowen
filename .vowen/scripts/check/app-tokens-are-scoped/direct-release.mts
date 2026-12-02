import {
  parsePayloadClientReference,
  parsePayloadCredentialReference,
} from '../../github/app-credentials-expressions.mts'

export interface DirectReleaseProducerBindings {
  readonly condition: unknown
  readonly command: unknown
  readonly actionPath: unknown
  readonly clientId: unknown
  readonly privateKey: unknown
  readonly owner: unknown
  readonly permissions: unknown
  readonly repositories: unknown
  readonly environmentNames: readonly unknown[]
}

const REQUIRED_ENVIRONMENT_NAMES = [
  'APP_PRIVATE_KEY',
  'CLIENT_ID',
  'GITHUB_ACTION_PATH',
  'OWNER',
  'PERMISSIONS',
  'REPOSITORIES',
]

function unwrapExpression(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  return /^\$\{\{\s*(?<body>.*?)\s*\}\}$/u.exec(value)?.groups?.['body']
}

// eslint-disable-next-line complexity -- nested state.
function splitConjuncts(expression: string): string[] | undefined {
  const terms: string[] = []
  let quote: string | undefined
  let depth = 0
  let start = 0
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index]!
    const characterCode = expression.charCodeAt(index)
    if (quote !== undefined) {
      if (character === quote) {
        if (
          quote === "'" &&
          expression.charCodeAt(index + 1) === 39 /* "'" */
        ) {
          index += 1
        } else {
          quote = undefined
        }
      }
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
      continue
    }
    if (
      characterCode === 33 /* ! */ &&
      expression.charCodeAt(index + 1) !== 61 /* equals */
    ) {
      return undefined
    }
    if (
      characterCode === 124 /* | */ &&
      expression.charCodeAt(index + 1) === 124 /* vertical bar */
    ) {
      return undefined
    }
    if (characterCode === 40 /* ( */) {
      depth += 1
      continue
    }
    if (characterCode === 41 /* ) */) {
      depth -= 1
      if (depth < 0) {
        return undefined
      }
      continue
    }
    if (
      characterCode === 38 /* & */ &&
      expression.charCodeAt(index + 1) === 38 /* ampersand */ &&
      depth === 0
    ) {
      terms.push(expression.slice(start, index).trim())
      start = index + 2
      index += 1
    }
  }
  if (quote !== undefined || depth !== 0) {
    return undefined
  }
  terms.push(expression.slice(start).trim())
  return terms.some(term => term.length === 0) ? undefined : terms
}

// eslint-disable-next-line complexity -- nested state.
function unwrapGroup(term: string): string | undefined {
  if (!term.startsWith('(') || !term.endsWith(')')) {
    return undefined
  }
  let quote: string | undefined
  let depth = 0
  for (let index = 0; index < term.length; index += 1) {
    const character = term[index]!
    const characterCode = term.charCodeAt(index)
    if (quote !== undefined) {
      if (character === quote) {
        if (quote === "'" && term.charCodeAt(index + 1) === 39 /* "'" */) {
          index += 1
        } else {
          quote = undefined
        }
      }
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
      continue
    }
    if (characterCode === 40 /* ( */) {
      depth += 1
    } else if (characterCode === 41 /* ) */) {
      depth -= 1
      if (depth === 0 && index !== term.length - 1) {
        return undefined
      }
    }
  }
  return depth === 0 && quote === undefined
    ? term.slice(1, -1).trim()
    : undefined
}

function isPositiveTrustAtom(term: string): boolean {
  // Match the trust output equality with either accepted quote style.
  return /^steps\.content-trust\.outputs\.trusted\s*==\s*(['"])true\1$/u.test(
    term,
  )
}

function hasPositiveTrustConjunct(expression: string): boolean {
  const terms = splitConjuncts(expression)
  if (terms === undefined) {
    return false
  }
  return terms.some(term => {
    if (isPositiveTrustAtom(term)) {
      return true
    }
    const group = unwrapGroup(term)
    return group !== undefined && hasPositiveTrustConjunct(group)
  })
}

export function directReleaseTrustIsPositive(value: unknown): boolean {
  const expression = unwrapExpression(value)
  return expression !== undefined && hasPositiveTrustConjunct(expression)
}

function hasOwnedMinterCommand(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^[ \t]*node[ \t]+"(?:\$GITHUB_ACTION_PATH|\$\{GITHUB_ACTION_PATH\})\/mint-app-installation-token\.mjs"[ \t]*$/u.test(
      value,
    )
  )
}

function hasOwnedMinterPath(value: unknown): boolean {
  return /^\$\{\{\s*github\.workspace\s*\}\}\/\.github\/actions\/vowen\/github-release-app-token$(?![\s\S])/u.test(
    typeof value === 'string' ? value : '',
  )
}

function hasReleaseCredentials(
  clientId: unknown,
  privateKey: unknown,
): boolean {
  const client = parsePayloadClientReference(clientId)
  const key = parsePayloadCredentialReference(privateKey)
  return (
    client?.name === 'VOWEN_RELEASE_CLIENT_ID' &&
    (client.context === 'dual' || client.context === 'secrets') &&
    key?.context === 'secrets' &&
    key.name === 'VOWEN_RELEASE_APP_PRIVATE_KEY'
  )
}

function isCurrentRepositoryOwner(value: unknown): boolean {
  return unwrapExpression(value) === 'github.repository_owner'
}

function isCurrentRepositoryName(value: unknown): boolean {
  return unwrapExpression(value) === 'github.event.repository.name'
}

function hasExactPermissions(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(value)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return false
    }
    const permissions = parsed as Record<string, unknown>
    const entries = Object.entries(permissions)
    return (
      entries.length === 2 &&
      permissions['actions'] === 'write' &&
      permissions['contents'] === 'read'
    )
  } catch {
    return false
  }
}

function hasExactEnvironmentNames(names: readonly unknown[]): boolean {
  return (
    names.length === REQUIRED_ENVIRONMENT_NAMES.length &&
    REQUIRED_ENVIRONMENT_NAMES.every(name => names.includes(name))
  )
}

export function isDirectReleaseActionProducer(
  bindings: DirectReleaseProducerBindings,
): boolean {
  return (
    directReleaseTrustIsPositive(bindings.condition) &&
    hasOwnedMinterCommand(bindings.command) &&
    hasOwnedMinterPath(bindings.actionPath) &&
    hasReleaseCredentials(bindings.clientId, bindings.privateKey) &&
    isCurrentRepositoryOwner(bindings.owner) &&
    isCurrentRepositoryName(bindings.repositories) &&
    hasExactPermissions(bindings.permissions) &&
    hasExactEnvironmentNames(bindings.environmentNames)
  )
}
