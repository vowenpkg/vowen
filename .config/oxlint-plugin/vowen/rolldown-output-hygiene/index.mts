/*
 * @file Enforce Rolldown output and lifecycle hygiene per nodejs/undici#6366:
 *   - Reference: https://github.com/nodejs/undici/pull/6366
 *   1. Require `charset: 'ascii'` on Rolldown output configs and
 *      `bundle.generate()` / `bundle.write()` options so V8 loads bundles as
 *      single-byte Latin-1 scripts instead of two-byte UTF-16.
 *   2. Require stripping JSDoc comments (`comments: false` or
 *      `comments: { ..., jsdoc: false }`) and forbid deprecated `legalComments`
 *      in favor of `comments.legal`.
 *   3. Require programmatic `rolldown(...)` callers to close the bundle inside
 *      a `finally` block (`try { ... } finally { await bundle.close() }`).
 *   4. Forbid `keepNames: true` in `esbuild` configs (emits unconditional
 *      `__name()` wrappers that transition functions/classes to V8 dictionary
 *      mode `Normalize_AttributesMismatchProtoMap`; use Rolldown >= 1.4.0).
 */

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

const UNDICI_PR_URL = 'https://github.com/nodejs/undici/pull/6366'
const COMPILE_HINT_DOC_URL =
  'https://rolldown.rs/reference/OutputOptions.postBanner#adding-a-v8-compile-hint-to-a-startup-chunk'
const COMPILE_HINT_ISSUE_URL =
  'https://github.com/rolldown/rolldown/issues/5344'

// Rolldown config paths (root configs, .config/rolldown/*.config.*, pasta config).
const ROLLDOWN_CONFIG_PATH_RE =
  /(?:^|\/)(?:\.config\/(?:vowen\/|repo\/)?rolldown\/(?:[^/]+\/)*[^/]+\.config\.[cm]?[jt]s$|packages\/pasta\/rolldown\/config\.[cm]?[jt]s$|rolldown(?:\.[^/]+)*\.config\.[cm]?[jt]s$)/iu

// esbuild config paths.
const ESBUILD_CONFIG_PATH_RE =
  /(?:^|\/)esbuild(?:\.[^/]+)*\.config\.[cm]?[jt]s$/iu

// Keys that identify a Rolldown OutputOptions object literal.
const OUTPUT_OPTION_KEYS = new Set([
  'banner',
  'charset',
  'chunkFileNames',
  'codeSplitting',
  'comments',
  'dir',
  'entryFileNames',
  'file',
  'format',
  'keepNames',
  'legalComments',
  'minify',
  'postBanner',
  'sourcemap',
])

function toPosix(value: string): string {
  return value.replaceAll('\\', '/')
}

function getPropertyKeyName(prop: AstNode): string | undefined {
  if (prop.type !== 'Property' || ('computed' in prop && prop.computed)) {
    return undefined
  }
  const key = 'key' in prop ? prop.key : undefined
  if (!key) {
    return undefined
  }
  if (key.type === 'Identifier') {
    return key.name
  }
  if (key.type === 'Literal' && typeof key.value === 'string') {
    return key.value
  }
  return undefined
}

function findProperty(
  obj: AstNode<'ObjectExpression'>,
  name: string,
): AstNode<'Property'> | undefined {
  for (const prop of obj.properties) {
    if (prop.type === 'Property' && getPropertyKeyName(prop) === name) {
      return prop
    }
  }
  return undefined
}

function isRolldownOutputObject(obj: AstNode<'ObjectExpression'>): boolean {
  for (const prop of obj.properties) {
    const key = getPropertyKeyName(prop)
    if (key && OUTPUT_OPTION_KEYS.has(key)) {
      return true
    }
  }
  return false
}

function hasAsciiCharset(obj: AstNode<'ObjectExpression'>): boolean {
  const prop = findProperty(obj, 'charset')
  if (!prop) {
    return false
  }
  return prop.value.type === 'Literal' && prop.value.value === 'ascii'
}

function stripsJsdocComments(obj: AstNode<'ObjectExpression'>): boolean {
  const prop = findProperty(obj, 'comments')
  if (!prop) {
    return false
  }
  if (prop.value.type === 'Literal' && prop.value.value === false) {
    return true
  }
  if (prop.value.type === 'ObjectExpression') {
    const jsdocProp = findProperty(prop.value, 'jsdoc')
    return (
      jsdocProp !== undefined &&
      jsdocProp.value.type === 'Literal' &&
      jsdocProp.value.value === false
    )
  }
  return false
}

function isCodeSplittingDisabled(obj: AstNode<'ObjectExpression'>): boolean {
  const prop = findProperty(obj, 'codeSplitting')
  return (
    prop !== undefined &&
    prop.value.type === 'Literal' &&
    prop.value.value === false
  )
}

function getStaticStringValue(node: AstNode): string | undefined {
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (
    node.type === 'TemplateLiteral' &&
    'expressions' in node &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0 &&
    'quasis' in node &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1
  ) {
    const quasi = node.quasis[0] as {
      value?: { cooked?: string; raw?: string }
    }
    return quasi.value?.cooked ?? quasi.value?.raw
  }
  return undefined
}

function nodeContainsCompileHint(node: unknown): boolean {
  if (!node || typeof node !== 'object') {
    return false
  }
  if (Array.isArray(node)) {
    return node.some(item => nodeContainsCompileHint(item))
  }
  const candidate = node as AstNode
  if (typeof candidate.type !== 'string') {
    return false
  }
  const str = getStaticStringValue(candidate)
  if (str !== undefined) {
    return str.includes('allFunctionsCalledOnLoad')
  }
  for (const [key, value] of Object.entries(candidate)) {
    if (key === 'parent' || key === 'loc' || key === 'range') {
      continue
    }
    if (nodeContainsCompileHint(value)) {
      return true
    }
  }
  return false
}

function isCloseCallExpression(node: AstNode): boolean {
  if (node.type !== 'CallExpression' || !('callee' in node)) {
    return false
  }
  const { callee } = node
  if (callee.type !== 'MemberExpression' || callee.computed) {
    return false
  }
  return (
    callee.property.type === 'Identifier' && callee.property.name === 'close'
  )
}

function containsCloseCall(node: unknown): boolean {
  if (!node || typeof node !== 'object') {
    return false
  }
  if (Array.isArray(node)) {
    return node.some(item => containsCloseCall(item))
  }
  const candidate = node as AstNode
  if (typeof candidate.type !== 'string') {
    return false
  }
  if (isCloseCallExpression(candidate)) {
    return true
  }
  for (const [key, value] of Object.entries(candidate)) {
    if (key === 'parent' || key === 'loc' || key === 'range') {
      continue
    }
    if (containsCloseCall(value)) {
      return true
    }
  }
  return false
}

function isBundleGenerateOrWriteCall(node: AstNode<'CallExpression'>): boolean {
  const { callee } = node
  if (callee.type !== 'MemberExpression' || callee.computed) {
    return false
  }
  if (callee.property.type !== 'Identifier') {
    return false
  }
  return callee.property.name === 'generate' || callee.property.name === 'write'
}

function isRolldownInvocation(
  node: AstNode<'CallExpression'>,
  rolldownCalleeNames: Set<string>,
): boolean {
  const { callee } = node
  if (callee.type === 'Identifier') {
    return rolldownCalleeNames.has(callee.name)
  }
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'rolldown'
  ) {
    return true
  }
  return false
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      category: 'Performance',
      description: `Enforce Rolldown output and lifecycle hygiene (charset: 'ascii', JSDoc stripping, finally bundle.close(), and no esbuild keepNames) per ${UNDICI_PR_URL}.`,
      recommended: true,
      url: UNDICI_PR_URL,
    },
    messages: {
      compileHintInBanner: `Emit V8 explicit compile hints via \`output.postBanner\` (after minification), not \`output.banner\` (see ${COMPILE_HINT_DOC_URL} and ${COMPILE_HINT_ISSUE_URL}).`,
      deprecatedLegalComments: `Use \`comments: { legal: true, annotation: true, jsdoc: false }\` instead of deprecated \`legalComments\` in Rolldown output config (see ${UNDICI_PR_URL}).`,
      missingAsciiCharset: `Set \`charset: 'ascii'\` in Rolldown output options so V8 loads bundles as single-byte Latin-1 scripts instead of two-byte UTF-16 (see ${UNDICI_PR_URL}).`,
      missingJsdocStrip: `Strip JSDoc in Rolldown output options (\`comments: { legal: true, annotation: true, jsdoc: false }\` or \`comments: false\`) to cut bundle bloat (see ${UNDICI_PR_URL}).`,
      noEsbuildKeepNames: `Avoid \`keepNames: true\` with esbuild; it emits unconditional \`__name()\` calls that transition functions/classes to V8 dictionary mode (see ${UNDICI_PR_URL}). Migrate to Rolldown >= 1.4.0.`,
      unclosedRolldownBundle: `Close programmatic \`rolldown()\` handles inside a \`try { ... } finally { await bundle.close() }\` block to avoid leaking native handles (see ${UNDICI_PR_URL}).`,
      unscopedCompileHint: `Scope \`output.postBanner\` V8 compile hints to startup chunks via a function (e.g. \`postBanner: chunk => (chunk.isEntry ? '//# allFunctionsCalledOnLoad' : '')\`) so lazy chunks are not eagerly compiled (see ${COMPILE_HINT_DOC_URL}).`,
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = toPosix(context.filename ?? context.getFilename?.() ?? '')
    let isRolldownFile = ROLLDOWN_CONFIG_PATH_RE.test(filename)
    let isEsbuildFile = ESBUILD_CONFIG_PATH_RE.test(filename)
    const rolldownCalleeNames = new Set<string>(['rolldown'])
    const outputObjects: Array<AstNode<'ObjectExpression'>> = []
    const esbuildKeepNamesNodes: Array<AstNode<'Property'>> = []
    const rolldownCalls: Array<AstNode<'CallExpression'>> = []
    let hasFinallyClose = false

    function collectOutputObject(node: AstNode): void {
      if (node.type === 'ObjectExpression' && isRolldownOutputObject(node)) {
        outputObjects.push(node)
        return
      }
      if (node.type === 'ArrayExpression') {
        for (const el of node.elements) {
          if (
            el &&
            el.type === 'ObjectExpression' &&
            isRolldownOutputObject(el)
          ) {
            outputObjects.push(el)
          }
        }
      }
    }

    function inspectOutputObject(obj: AstNode<'ObjectExpression'>): void {
      const legalProp = findProperty(obj, 'legalComments')
      if (legalProp) {
        context.report({
          node: legalProp,
          messageId: 'deprecatedLegalComments',
        })
      }
      if (!hasAsciiCharset(obj)) {
        context.report({
          node: obj,
          messageId: 'missingAsciiCharset',
        })
      }
      if (!stripsJsdocComments(obj)) {
        context.report({
          node: obj,
          messageId: 'missingJsdocStrip',
        })
      }
      const bannerProp = findProperty(obj, 'banner')
      if (bannerProp && nodeContainsCompileHint(bannerProp.value)) {
        context.report({
          node: bannerProp,
          messageId: 'compileHintInBanner',
        })
      }
      const postBannerProp = findProperty(obj, 'postBanner')
      if (postBannerProp && !isCodeSplittingDisabled(obj)) {
        const staticPostBanner = getStaticStringValue(postBannerProp.value)
        if (
          staticPostBanner !== undefined &&
          staticPostBanner.includes('allFunctionsCalledOnLoad')
        ) {
          context.report({
            node: postBannerProp,
            messageId: 'unscopedCompileHint',
          })
        }
      }
    }

    return {
      __proto__: null,
      ImportDeclaration(node: AstNode<'ImportDeclaration'>): void {
        if (
          node.source.type !== 'Literal' ||
          typeof node.source.value !== 'string'
        ) {
          return
        }
        const source = node.source.value
        if (source === 'rolldown' || source.startsWith('rolldown/')) {
          isRolldownFile = true
          for (const spec of node.specifiers) {
            if (
              spec.type === 'ImportSpecifier' &&
              spec.imported.type === 'Identifier' &&
              spec.imported.name === 'rolldown'
            ) {
              rolldownCalleeNames.add(spec.local.name)
            }
          }
        }
        if (source === 'esbuild' || source.startsWith('esbuild/')) {
          isEsbuildFile = true
        }
      },
      ImportExpression(node: AstNode<'ImportExpression'>): void {
        if (
          node.source.type === 'Literal' &&
          node.source.value === 'rolldown'
        ) {
          isRolldownFile = true
        }
        if (node.source.type === 'Literal' && node.source.value === 'esbuild') {
          isEsbuildFile = true
        }
      },
      Property(node: AstNode<'Property'>): void {
        const key = getPropertyKeyName(node)
        if (key === 'output') {
          collectOutputObject(node.value)
        }
        if (
          key === 'keepNames' &&
          node.value.type === 'Literal' &&
          node.value.value === true
        ) {
          esbuildKeepNamesNodes.push(node)
        }
      },
      CallExpression(node: AstNode<'CallExpression'>): void {
        if (isBundleGenerateOrWriteCall(node)) {
          const firstArg = node.arguments[0]
          if (firstArg) {
            collectOutputObject(firstArg)
          }
        }
        if (isRolldownInvocation(node, rolldownCalleeNames)) {
          rolldownCalls.push(node)
        }
      },
      TryStatement(node: AstNode<'TryStatement'>): void {
        if (node.finalizer && containsCloseCall(node.finalizer)) {
          hasFinallyClose = true
        }
      },
      'Program:exit'(): void {
        if (isEsbuildFile) {
          for (const prop of esbuildKeepNamesNodes) {
            context.report({ node: prop, messageId: 'noEsbuildKeepNames' })
          }
        }
        if (!isRolldownFile) {
          return
        }
        const seen = new Set<AstNode>()
        for (const obj of outputObjects) {
          if (seen.has(obj)) {
            continue
          }
          seen.add(obj)
          inspectOutputObject(obj)
        }
        if (rolldownCalls.length > 0 && !hasFinallyClose) {
          for (const call of rolldownCalls) {
            context.report({
              node: call,
              messageId: 'unclosedRolldownBundle',
            })
          }
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
