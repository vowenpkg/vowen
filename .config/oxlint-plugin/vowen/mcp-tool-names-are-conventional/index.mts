/*
 * @file Flag an MCP tool name that breaks the ecosystem naming convention.
 *
 *   An MCP client namespaces a tool by its SERVER, reaching `check` on the
 *   `vowen` server as `mcp__vowen__check`. So a name that repeats the server
 *   says it twice. The convention across the ecosystem is to prefix only when
 *   ONE server spans SEVERAL domains: Playwright ships `browser_*` because it
 *   does, while single-domain servers (chrome-devtools, fff, vowen-mcp) ship
 *   bare names.
 *
 *   Three defects, all read off the `tools` array a `tools/list` returns:
 *
 *   1. REPEATED PREFIX. Tool names repeat a statically declared local server
 *      name. A module's shared prefix alone cannot establish redundancy:
 *      separate modules can contribute different domains to one server.
 *
 *   2. FACADE NAME. `discover`, `execute`, `invoke`, `run`, `call` - the Rovo
 *      v2 shape, where ~50 named tools collapse into two generic ones. That
 *      moves tool search INTO the server, where the client's own search cannot
 *      see it and the model was never trained on it. Expose the real tools and
 *      let the client compose them.
 *
 *   3. NON-SNAKE_CASE. The ecosystem is snake_case (`navigate_page`,
 *      `list_tickets`, `package_file_grep`). camelCase is the Rovo v1 outlier.
 *
 *   Scope: an object literal carrying BOTH `name` and `inputSchema`, which is
 *   the MCP tool-definition shape. That keeps the rule off every other object
 *   with a `name` field. No autofix: a tool rename is a client-visible contract
 *   change, so it is a deliberate act, never a per-file rewrite.
 */

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

// The generic names a facade collapses to. A server exposing one of these is
// almost never naming a real capability; it is hiding the rest behind a
// dispatcher.
const FACADE_NAMES: ReadonlySet<string> = new Set([
  'call',
  'discover',
  'execute',
  'invoke',
  'run',
])

// require-regex-comment: the full allowed alphabet, one flat class with a
// single quantifier. The structural rules (no leading digit, no leading or
// trailing separator, no doubled separator) are checked separately rather than
// folded into a nested-quantifier pattern, which scanners read as a
// backtracking risk.
const SNAKE_ALPHABET_RE = /^[a-z0-9_]+$/

/**
 * Whether `name` is snake_case: lowercase words joined by single underscores.
 *
 * Rejects camelCase, kebab-case, a leading digit, and a leading, trailing, or
 * doubled underscore.
 */
export function isSnakeCase(name: string): boolean {
  if (!SNAKE_ALPHABET_RE.test(name)) {
    return false
  }
  if (name.startsWith('_') || name.endsWith('_') || name.includes('__')) {
    return false
  }
  const first = name[0]!
  return first < '0' || first > '9'
}

/**
 * The leading `<word>_` every name shares, or undefined when they do not share
 * one.
 *
 * Undefined for a single tool too: one name cannot establish that its prefix is
 * redundant, and a server with one tool has no namespace to repeat.
 */
export function redundantPrefix(names: readonly string[]): string | undefined {
  if (names.length < 2) {
    return undefined
  }
  const first = names[0]!
  const underscore = first.indexOf('_')
  if (underscore <= 0) {
    return undefined
  }
  const prefix = first.slice(0, underscore)
  for (let i = 1, { length } = names; i < length; i += 1) {
    if (!names[i]!.startsWith(`${prefix}_`)) {
      return undefined
    }
  }
  return prefix
}

/**
 * Whether `node` is an object literal shaped like an MCP tool definition.
 *
 * Both keys are required. `name` alone matches half the objects in a codebase.
 */
function isToolDefinition(node: AstNode): boolean {
  const properties = node.type === 'ObjectExpression' ? node.properties : []
  let hasName = false
  let hasSchema = false
  for (let i = 0, { length } = properties; i < length; i += 1) {
    const property = properties[i]
    if (property?.type !== 'Property') {
      continue
    }
    const key = property.key
    const keyName =
      key.type === 'Identifier'
        ? key.name
        : key.type === 'Literal'
          ? key.value
          : undefined
    if (keyName === 'name') {
      hasName = true
    } else if (keyName === 'inputSchema') {
      hasSchema = true
    }
  }
  return hasName && hasSchema
}

/**
 * The string literal a tool definition's `name` holds, with its node.
 *
 * Answers undefined for a computed or non-literal name, which this rule cannot
 * read and does not guess at.
 */
function toolNameOf(
  node: AstNode,
): { node: AstNode; value: string } | undefined {
  const properties = node.type === 'ObjectExpression' ? node.properties : []
  for (let i = 0, { length } = properties; i < length; i += 1) {
    const property = properties[i]
    if (property?.type !== 'Property') {
      continue
    }
    const key = property.key
    if (
      (key.type === 'Identifier'
        ? key.name
        : key.type === 'Literal'
          ? key.value
          : undefined) !== 'name'
    ) {
      continue
    }
    const value = property?.value
    if (value?.type === 'Literal' && typeof value.value === 'string') {
      return { node: value, value: value.value }
    }
    return undefined
  }
  return undefined
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Require MCP tool names to follow the ecosystem convention - snake_case, no repeat of the server name, no discover/execute facade.',
      category: 'Stylistic Issues',
      recommended: true,
    },
    messages: {
      facadeName:
        "MCP tool '{{name}}' is a facade - expose the real tools and let the client's own tool search compose them.",
      repeatedPrefix:
        "MCP tool '{{name}}' repeats the server namespace - a client already reaches it as `mcp__<server>__{{name}}`, so drop the '{{prefix}}_' prefix.",
      notSnakeCase:
        "MCP tool '{{name}}' is not snake_case - the ecosystem uses names like `navigate_page` and `package_file_grep`.",
    },
    schema: [],
  },

  create(context: RuleContext) {
    const found: Array<{ node: AstNode; value: string }> = []
    const serverNames = new Set<string>()
    return {
      NewExpression(node: AstNode<'NewExpression'>) {
        if (
          node.callee.type !== 'Identifier' ||
          !['Server', 'McpServer'].includes(node.callee.name)
        ) {
          return
        }
        const metadata = node.arguments[0]
        if (metadata?.type === 'ObjectExpression') {
          const name = toolNameOf(metadata)
          if (name) {
            serverNames.add(name.value)
          }
        }
      },
      ObjectExpression(node: AstNode<'ObjectExpression'>) {
        if (!isToolDefinition(node)) {
          return
        }
        const name = toolNameOf(node)
        if (name === undefined) {
          return
        }
        found.push(name)
        if (FACADE_NAMES.has(name.value)) {
          context.report({
            node: name.node,
            messageId: 'facadeName',
            data: { name: name.value },
          })
          return
        }
        if (!isSnakeCase(name.value)) {
          context.report({
            node: name.node,
            messageId: 'notSnakeCase',
            data: { name: name.value },
          })
        }
      },
      // The shared-prefix verdict needs every tool in the file, so it runs once
      // the traversal has seen them all.
      'Program:exit'() {
        const prefix = redundantPrefix(found.map(entry => entry.value))
        if (
          prefix === undefined ||
          serverNames.size !== 1 ||
          !serverNames.has(prefix)
        ) {
          return
        }
        for (let i = 0, { length } = found; i < length; i += 1) {
          context.report({
            node: found[i]!.node,
            messageId: 'repeatedPrefix',
            data: { name: found[i]!.value, prefix },
          })
        }
      },
    }
  },
}

// Oxlint loads a rule module via dynamic import and expects the rule object as
// the default export.
// oxlint-disable-next-line vowen/no-default-export -- oxlint loads a rule
export default rule
