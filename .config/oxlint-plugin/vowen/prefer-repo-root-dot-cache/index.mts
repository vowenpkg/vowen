import { normalizePath } from '../../../../.vowen/scripts/paths/normalize.mts'

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

// Match dependency-owned caches at path boundaries after separator normalization.
const NODE_MODULES_CACHE_RE = /(?:^|\/)node_modules\/\.cache(?:\/|$)/

function stringValue(node: AstNode): string | undefined {
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (node.type === 'TemplateElement') {
    return node.value.cooked ?? undefined
  }
  return undefined
}

function isPathCall(node: AstNode): node is AstNode<'CallExpression'> {
  if (node.type !== 'CallExpression') {
    return false
  }
  const callee = node.callee
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    (callee.property.name === 'join' || callee.property.name === 'resolve')
  )
}

function isExternalRoot(node: AstNode): boolean {
  const literal = stringValue(node)
  if (literal !== undefined) {
    // Absolute drive paths, POSIX roots, and home-relative roots are external.
    return /^(?:[A-Za-z]:[\\/]|\/|~\/)/.test(literal)
  }
  if (node.type === 'Identifier') {
    return ['home', 'homeDir', 'userHome', 'userHomeDir'].includes(node.name)
  }
  if (node.type === 'MemberExpression' && !node.computed) {
    return (
      node.property.type === 'Identifier' &&
      ['home', 'homeDir', 'userHomeDir'].includes(node.property.name)
    )
  }
  if (node.type !== 'CallExpression') {
    return false
  }
  const callee = node.callee
  return (
    (callee.type === 'Identifier' &&
      ['getUserHomeDir', 'homedir', 'tmpdir', 'getVowenCacacheDir'].includes(
        callee.name,
      )) ||
    (callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.property.type === 'Identifier' &&
      ['homedir', 'tmpdir'].includes(callee.property.name))
  )
}

function pathIssue(
  value: string,
): 'dependencyCache' | 'unownedCache' | undefined {
  const normalized = normalizePath(value)
  if (NODE_MODULES_CACHE_RE.test(normalized)) {
    return 'dependencyCache'
  }
  const parts = normalized.split('/')
  const cache = parts.indexOf('.cache')
  if (cache < 0 || cache === parts.length - 1) {
    return undefined
  }
  const owner = parts[cache + 1]
  if (owner === 'vowen' || owner === 'repo') {
    return undefined
  }
  return 'unownedCache'
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Keep repository caches under .cache/vowen or .cache/repo according to the writer.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: undefined,
    messages: {
      pathLiteral:
        'Cache path {{value}} is wiped by dependency cleanup; use VOWEN_CACHE_DIR or REPO_CACHE_DIR from paths.mts.',
      pathJoin:
        'Dependency caches are removed by dependency cleanup; use VOWEN_CACHE_DIR or REPO_CACHE_DIR from paths.mts.',
      unownedCache:
        'Repository cache entries need a vowen or repo owner immediately under .cache; use VOWEN_CACHE_DIR or REPO_CACHE_DIR from paths.mts.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    function checkLiteral(node: AstNode<'Literal' | 'TemplateElement'>): void {
      const raw = stringValue(node)
      if (!raw || /[\n\r"'\x60]/.test(raw)) {
        return
      }
      const normalized = normalizePath(raw)
      if (NODE_MODULES_CACHE_RE.test(normalized)) {
        context.report({ node, messageId: 'pathLiteral', data: { value: raw } })
        return
      }
      if (isPathCall(node.parent) || node.type === 'TemplateElement') {
        return
      }
      if (
        (normalized.startsWith('.cache/') ||
          normalized.startsWith('./.cache/')) &&
        pathIssue(normalized) === 'unownedCache'
      ) {
        context.report({ node, messageId: 'unownedCache' })
      }
    }

    function checkPathCall(node: AstNode<'CallExpression'>): void {
      if (!isPathCall(node)) {
        return
      }
      const parts = node.arguments.map(arg =>
        arg.type === 'Identifier' && arg.name === 'TOOL_CACHE_DIR'
          ? '.cache'
          : (stringValue(arg) ?? '<dynamic>'),
      )
      const issue = pathIssue(parts.join('/'))
      if (!issue) {
        return
      }
      if (issue === 'dependencyCache') {
        if (
          parts.some(part => NODE_MODULES_CACHE_RE.test(normalizePath(part)))
        ) {
          return
        }
        context.report({ node, messageId: 'pathJoin' })
        return
      }
      const root = node.arguments[0]
      if (root && isExternalRoot(root)) {
        return
      }
      context.report({ node, messageId: 'unownedCache' })
    }

    function checkTemplate(node: AstNode<'TemplateLiteral'>): void {
      if (
        node.quasis.some(part =>
          NODE_MODULES_CACHE_RE.test(normalizePath(stringValue(part) ?? '')),
        )
      ) {
        return
      }
      const parts: string[] = []
      for (let index = 0; index < node.quasis.length; index += 1) {
        const text = stringValue(node.quasis[index]!) ?? ''
        if (/[\n\r"'\x60]/.test(text)) {
          return
        }
        parts.push(text)
        if (index < node.expressions.length) {
          const expression = node.expressions[index]!
          if (index === 0 && text === '' && isExternalRoot(expression)) {
            return
          }
          parts.push(
            expression.type === 'Identifier' &&
              expression.name === 'TOOL_CACHE_DIR'
              ? '.cache'
              : '<dynamic>',
          )
        }
      }
      const text = parts.join('')
      if (
        !text.startsWith('.cache/') &&
        !text.startsWith('./.cache/') &&
        !text.startsWith('<dynamic>/.cache/')
      ) {
        return
      }
      if (pathIssue(text) === 'unownedCache') {
        context.report({ node, messageId: 'unownedCache' })
      }
    }

    return {
      __proto__: null,
      Literal: checkLiteral,
      TemplateElement: checkLiteral,
      CallExpression: checkPathCall,
      TemplateLiteral: checkTemplate,
    }
  },
}

// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
