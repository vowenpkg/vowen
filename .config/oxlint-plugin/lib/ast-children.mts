import type { AstNode, RuleContext } from './rule/types.mts'

type VisitorConfig = Pick<RuleContext['sourceCode'], 'visitorKeys'>

function isNativeChildNode(
  value: unknown,
  config: VisitorConfig,
): value is AstNode {
  if (
    !value ||
    typeof value !== 'object' ||
    !('type' in value) ||
    typeof value.type !== 'string' ||
    !Object.hasOwn(config.visitorKeys, value.type) ||
    !('range' in value)
  ) {
    return false
  }
  const range: unknown = value.range
  return (
    Array.isArray(range) &&
    range.length === 2 &&
    range.every((offset: unknown) => typeof offset === 'number')
  )
}

export function getAstChildren(
  node: AstNode,
  config: VisitorConfig,
): AstNode[] {
  const children: AstNode[] = []
  for (const key of config.visitorKeys[node.type] ?? []) {
    if (key === 'parent') {
      continue
    }
    const value: unknown = Reflect.get(node, key)
    const candidates: readonly unknown[] = Array.isArray(value)
      ? value
      : [value]
    for (const candidate of candidates) {
      if (isNativeChildNode(candidate, config)) {
        children.push(candidate)
      }
    }
  }
  return children
}
