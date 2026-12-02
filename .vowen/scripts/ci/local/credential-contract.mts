import { CI_SECRET_ONLY_NAMES } from '../../github/ci/catalog.mts'
import { parseDocument } from 'yaml'

/**
 * @file Pure Agent-CI contract helpers. They identify only the workflow names
 *   that Local CI will request without accepting credential values.
 */

export const LOCAL_CI_PASSTHROUGH_ENV = [
  'HOME',
  'LOGNAME',
  'PATH',
  'SHELL',
  'TMPDIR',
  'USER',
  'AI_AGENT',
  'DOCKER_CONFIG',
  'DOCKER_CONTEXT',
  'BUILDX_CONFIG',
  'BUILDX_BUILDER',
  'LOCAL_CI_RUNNER_IMAGE',
] as const

function parseAgentCiVariables(
  values: readonly string[],
): Record<string, string> {
  const variables: Record<string, string> = Object.create(null)
  for (const value of values) {
    const separator = value.indexOf('=')
    const name = value.slice(0, separator)
    if (
      separator < 1 ||
      !/^[A-Z_][A-Z0-9_]*$/u.test(name) ||
      Object.hasOwn(variables, name)
    ) {
      throw new Error(
        'Public variables require unique --var UPPERCASE_NAME=value arguments',
      )
    }
    assertPublicCiVariable(name)
    variables[name] = value.slice(separator + 1)
  }
  return variables
}
function assertPublicCiVariable(name: string): void {
  if (CI_SECRET_ONLY_NAMES.includes(name.toUpperCase())) {
    throw new Error(
      'Declared CI secrets cannot use public variables. Use the secrets context and Fnox-backed credential setup.',
    )
  }
}

function readPublicCiVariables(text: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Public variable file must contain valid JSON.')
  }
  const entries = Array.isArray(parsed)
    ? parsed.map((entry: unknown) => {
        if (entry === null || typeof entry !== 'object') {
          throw new Error('Invalid public variable entry.')
        }
        return [Reflect.get(entry, 'name'), Reflect.get(entry, 'value')]
      })
    : parsed !== null && typeof parsed === 'object'
      ? Object.entries(parsed)
      : undefined
  if (!entries) {
    throw new Error(
      'Public variable file must contain an object or variable list.',
    )
  }
  return entries.map(([name, value]) => {
    if (typeof name !== 'string' || typeof value !== 'string') {
      throw new Error('Public variables require string names and values.')
    }
    return `${name}=${value}`
  })
}

export function validateLocalCiPublicArguments(
  argv: readonly string[],
  options: { readText?: ((file: string) => string) | undefined } = {},
): void {
  const values: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--var' || arg.startsWith('--var=')) {
      values.push(arg === '--var' ? (argv[++index] ?? '') : arg.slice(6))
    } else if (arg === '--var-file' || arg.startsWith('--var-file=')) {
      const filename = arg === '--var-file' ? argv[++index] : arg.slice(11)
      if (!filename || filename === '-' || !options.readText) {
        throw new Error(
          'Public variable files require a readable JSON file. Use explicit public --var arguments instead of stdin.',
        )
      }
      values.push(...readPublicCiVariables(options.readText(filename)))
    }
  }
  parseAgentCiVariables(values)
}

export interface WorkflowCredentialContract {
  readonly secrets: readonly string[]
  readonly variables: readonly string[]
}

function workflowExpressionTokens(expression: string): string[] {
  const tokens: string[] = []
  let index = 0
  while (index < expression.length) {
    const character = expression[index]!
    if (/\s/u.test(character)) {
      index += 1
      continue
    }
    if (character === "'" || character === '"') {
      const start = index
      index += 1
      let closed = false
      while (index < expression.length) {
        if (expression[index] === character) {
          index += 1
          if (expression[index] === character) {
            index += 1
            continue
          }
          closed = true
          break
        }
        index += 1
      }
      if (!closed) {
        throw new Error('Workflow expression contains an unterminated string')
      }
      tokens.push(expression.slice(start, index))
    } else if (/[A-Za-z_]/u.test(character)) {
      const start = index
      index += 1
      while (
        index < expression.length &&
        /[A-Za-z0-9_-]/u.test(expression[index]!)
      ) {
        index += 1
      }
      tokens.push(expression.slice(start, index))
    } else {
      tokens.push(character)
      index += 1
    }
  }
  return tokens
}

function workflowExpressions(value: string): string[] {
  const expressions: string[] = []
  let offset = 0
  while (offset < value.length) {
    const start = value.indexOf('${{', offset)
    if (start < 0) {
      break
    }
    let quote: string | undefined
    let index = start + 3
    for (; index < value.length; index += 1) {
      const character = value[index]!
      if (quote) {
        if (character === quote) {
          if (value[index + 1] === quote) {
            index += 1
          } else {
            quote = undefined
          }
        }
      } else if (character === "'" || character === '"') {
        quote = character
      } else if (
        character === '}' &&
        value.charCodeAt(index + 1) === 125 /* '}' */
      ) {
        break
      }
    }
    if (index === value.length) {
      throw new Error('Workflow expression is unterminated')
    }
    expressions.push(value.slice(start + 3, index))
    offset = index + 2
  }
  return expressions
}

function collectWorkflowReferences(
  expression: string,
  secrets: Set<string>,
  variables: Set<string>,
): void {
  const tokens = workflowExpressionTokens(expression)
  for (let index = 0; index < tokens.length; index += 1) {
    const context = tokens[index]!
    if (
      !['secrets', 'vars'].includes(context.toLowerCase()) ||
      tokens[index - 1] === '.'
    ) {
      continue
    }
    let name: string | undefined
    if (tokens[index + 1] === '.') {
      name = tokens[index + 2]
      index += 2
    } else if (tokens[index + 1] === '[' && tokens[index + 3] === ']') {
      const literal = tokens[index + 2]!
      if (
        (literal.startsWith("'") && literal.endsWith("'")) ||
        (literal.startsWith('"') && literal.endsWith('"'))
      ) {
        name = literal.slice(1, -1)
      }
      index += 3
    }
    if (
      !['secrets', 'vars'].includes(context) ||
      !name ||
      !/^[A-Z_][A-Z0-9_]*$/u.test(name)
    ) {
      throw new Error('Workflow uses an unsupported credential reference')
    }
    if (context === 'secrets') {
      secrets.add(name)
    } else {
      assertPublicCiVariable(name)
      variables.add(name)
    }
  }
}

export function requestedWorkflowCredentials(
  workflowText: string,
): WorkflowCredentialContract {
  const secrets = new Set<string>()
  const variables = new Set<string>()
  const document = parseDocument(workflowText, { uniqueKeys: true })
  if (document.errors.length) {
    throw new Error('Workflow YAML is invalid')
  }
  const pending: unknown[] = [document.toJS({ maxAliasCount: 0 })]
  while (pending.length) {
    const value = pending.pop()
    if (Array.isArray(value)) {
      pending.push(...value)
    } else if (value !== null && typeof value === 'object') {
      pending.push(...Object.values(value))
    } else if (typeof value === 'string') {
      for (const expression of workflowExpressions(value)) {
        collectWorkflowReferences(expression, secrets, variables)
      }
    }
  }
  return {
    secrets: [...secrets].toSorted(),
    variables: [...variables].toSorted(),
  }
}
