/*
 * @file Forbid slow regex constructs in Rolldown plugin hook filters:
 *   - Issue: https://github.com/rolldown/rolldown/issues/12240
 *   - Source (latest affected tag v1.5.0):
 *     https://github.com/rolldown/rolldown/blob/v1.5.0/crates/rolldown_utils/src/js_regex.rs#L101-L166
 *   1. Unicode-aware shorthands (`\b`, `\B`, `\w`, `\W`, `\d`, `\D`) in
 *      `filter.code` regexes — Rolldown compiles JS regex shorthands as
 *      Unicode-aware in Rust's `regex` crate, turning ~5 ms code filters into
 *      ~180 ms/build bottlenecks.
 *   2. Lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`) and backreferences (`\1`–`\9`,
 *      `\k<...>`) in `filter.code` or `filter.id` regexes — Rust's `regex`
 *      crate cannot compile them and falls back to the backtracking `regress`
 *      engine (~220 ms vs ~5 ms).
 *   Keys on common Rolldown/Vite/Rollup plugin & config paths, or any file
 *   importing `rolldown`, `@rolldown/pluginutils`, `vite`, or `unplugin`.
 */

import type { AstNode, RuleContext } from '../../lib/rule/types.mts'

const ROLLDOWN_ISSUE_URL = 'https://github.com/rolldown/rolldown/issues/12240'
const ROLLDOWN_FIX_PR_URL = 'https://github.com/rolldown/rolldown/pull/12247'
const ROLLDOWN_AFFECTED_TAG = 'v1.5.1'
const ROLLDOWN_SOURCE_URL = `https://github.com/rolldown/rolldown/blob/${ROLLDOWN_AFFECTED_TAG}/crates/rolldown_utils/src/js_regex.rs#L101-L166`

// Common Rolldown/Vite/Rollup plugin and config path patterns.
const ROLLDOWN_PLUGIN_PATH_RE =
  /(?:^|\/)(?:\.config\/(?:vowen\/|repo\/)?rolldown\/|rolldown\/(?:plugins|reference)\/|plugins\/rolldown\/|(?:rolldown|vite|rollup)(?:\.[^/]+)*\.config\.[cm]?[jt]s$|rolldown-plugin[^/]*\.[cm]?[jt]s$)/iu

// Package specifiers indicating a file authors a Rolldown/Vite/Unplugin plugin.
const ROLLDOWN_IMPORT_RE =
  /^(?:rolldown|@rolldown\/pluginutils|vite|unplugin)(?:\/|$)/u

const HOOK_NAMES = new Set(['transform', 'load', 'resolveId', 'renderChunk'])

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

function extractRegexSpec(
  node: AstNode,
): { pattern: string; flags: string } | undefined {
  if (node.type === 'Literal' && 'regex' in node) {
    const { regex } = node
    if (!regex || typeof regex !== 'object') {
      return undefined
    }
    const { pattern, flags } = regex as { pattern?: unknown; flags?: unknown }
    return typeof pattern === 'string'
      ? { pattern, flags: typeof flags === 'string' ? flags : '' }
      : undefined
  }
  if (
    (node.type === 'NewExpression' || node.type === 'CallExpression') &&
    'callee' in node &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'RegExp'
  ) {
    const args = 'arguments' in node ? node.arguments : []
    const firstArg = args[0]
    if (firstArg?.type === 'Literal' && typeof firstArg.value === 'string') {
      const secondArg = args[1]
      const flags =
        secondArg?.type === 'Literal' && typeof secondArg.value === 'string'
          ? secondArg.value
          : ''
      return { pattern: firstArg.value, flags }
    }
  }
  return undefined
}

function findRegressFallbackFlag(flags: string): string | undefined {
  if (flags.includes('y')) {
    return '/.../y'
  }
  if (flags.includes('v')) {
    return '/.../v'
  }
  return undefined
}

function isRolldownAtLeast(
  version: string | undefined,
  minMajor: number,
  minMinor: number,
  minPatch: number,
): boolean {
  if (!version) {
    return false
  }
  const match = /(\d+)\.(\d+)\.(\d+)/u.exec(version)
  if (!match) {
    return false
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  if (major !== minMajor) {
    return major > minMajor
  }
  if (minor !== minMinor) {
    return minor > minMinor
  }
  return patch >= minPatch
}

function matchBackreference(pattern: string, i: number): string | undefined {
  const next = pattern[i + 1]
  if (next === undefined) {
    return undefined
  }
  if (next >= '1' && next <= '9') {
    return `\\${next}`
  }
  if (next === 'k' && pattern[i + 2] === '<') {
    return '\\k<...>'
  }
  return undefined
}

function matchLookaround(pattern: string, i: number): string | undefined {
  if (pattern[i + 1] !== '?') {
    return undefined
  }
  const third = pattern[i + 2]
  if (third === '=' || third === '!') {
    return `(?${third}...)`
  }
  const fourth = pattern[i + 3]
  if (third === '<' && (fourth === '=' || fourth === '!')) {
    return `(?<${fourth}...)`
  }
  return undefined
}

function findRegressFallbackFeature(pattern: string): string | undefined {
  let inCharClass = false
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === '\\') {
      if (!inCharClass) {
        const backref = matchBackreference(pattern, i)
        if (backref) {
          return backref
        }
      }
      i += 1
      continue
    }
    if (ch === '[') {
      inCharClass = true
      continue
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false
      continue
    }
    if (!inCharClass && ch === '(') {
      const lookaround = matchLookaround(pattern, i)
      if (lookaround) {
        return lookaround
      }
    }
  }
  return undefined
}

function findUnicodeShorthand(pattern: string): string | undefined {
  let inCharClass = false
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === '\\') {
      const next = pattern[i + 1]
      if (
        next === 'w' ||
        next === 'W' ||
        next === 'd' ||
        next === 'D' ||
        (!inCharClass && (next === 'b' || next === 'B'))
      ) {
        return `\\${next}`
      }
      i += 1
      continue
    }
    if (ch === '[') {
      inCharClass = true
      continue
    }
    if (ch === ']' && inCharClass) {
      inCharClass = false
    }
  }
  return undefined
}

function collectPatternNodes(node: AstNode, out: AstNode[]): void {
  if (extractRegexSpec(node) !== undefined) {
    out.push(node)
    return
  }
  if (node.type === 'ArrayExpression') {
    for (const element of node.elements) {
      if (element) {
        collectPatternNodes(element, out)
      }
    }
    return
  }
  if (node.type === 'ObjectExpression') {
    for (const prop of node.properties) {
      const key = getPropertyKeyName(prop)
      if (
        (key === 'include' || key === 'exclude') &&
        prop.type === 'Property'
      ) {
        collectPatternNodes(prop.value, out)
      }
    }
  }
}

function findFilterObject(
  hookObject: AstNode<'ObjectExpression'>,
): AstNode<'ObjectExpression'> | undefined {
  for (const prop of hookObject.properties) {
    if (
      prop.type === 'Property' &&
      getPropertyKeyName(prop) === 'filter' &&
      prop.value.type === 'ObjectExpression'
    ) {
      return prop.value
    }
  }
  return undefined
}

function hasHandlerProperty(obj: AstNode<'ObjectExpression'>): boolean {
  return obj.properties.some(
    prop => prop.type === 'Property' && getPropertyKeyName(prop) === 'handler',
  )
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      category: 'Performance',
      description: `Disallow Unicode shorthands (\`\\b\`/\`\\w\`/\`\\d\`) in Rolldown \`filter.code\` regexes and lookarounds/backreferences in Rolldown hook filters (as of rolldown@${ROLLDOWN_AFFECTED_TAG}; ${ROLLDOWN_ISSUE_URL}).`,
      recommended: true,
      url: ROLLDOWN_ISSUE_URL,
    },
    messages: {
      regressFallback: `Avoid \`{{feature}}\` in Rolldown \`filter.{{field}}\` regexes; it forces fallback from Rust \`regex\` to backtracking \`regress\` (as of rolldown@${ROLLDOWN_AFFECTED_TAG}; see ${ROLLDOWN_ISSUE_URL} and ${ROLLDOWN_SOURCE_URL}). Use a plain string or linear regex filter and refine inside \`handler\`.`,
      unicodeShorthand: `Avoid \`{{shorthand}}\` in Rolldown \`filter.code\` regexes; Rust compiles JS \`\\b\`/\`\\w\`/\`\\d\` as Unicode-aware (~30x slower as of rolldown@${ROLLDOWN_AFFECTED_TAG}; see ${ROLLDOWN_ISSUE_URL} and ${ROLLDOWN_SOURCE_URL}). Use a plain string filter, explicit ASCII class (\`[A-Za-z0-9_]\`, \`[0-9]\`), or omit redundant \`\\b\` and verify in \`handler\`.`,
    },
    schema: [
      {
        type: 'object',
        properties: {
          rolldownVersion: { type: 'string' },
        },
        additionalProperties: false,
      },
    ],
  },

  create(context: RuleContext) {
    const filename = toPosix(context.filename ?? context.getFilename?.() ?? '')
    const ruleOptions = context.options?.[0] as
      | { rolldownVersion?: string }
      | undefined
    const asciiFixed = isRolldownAtLeast(ruleOptions?.rolldownVersion, 1, 5, 1)
    let isRolldownFile = ROLLDOWN_PLUGIN_PATH_RE.test(filename)
    const pendingFilters: Array<AstNode<'ObjectExpression'>> = []

    function inspectFilterObject(filterObj: AstNode<'ObjectExpression'>): void {
      for (const prop of filterObj.properties) {
        if (prop.type !== 'Property') {
          continue
        }
        const field = getPropertyKeyName(prop)
        if (field !== 'code' && field !== 'id') {
          continue
        }
        const patternNodes: AstNode[] = []
        collectPatternNodes(prop.value, patternNodes)
        for (const patternNode of patternNodes) {
          const spec = extractRegexSpec(patternNode)
          if (spec === undefined) {
            continue
          }
          const regressFeature =
            findRegressFallbackFlag(spec.flags) ??
            findRegressFallbackFeature(spec.pattern)
          if (regressFeature) {
            context.report({
              node: patternNode,
              messageId: 'regressFallback',
              data: { feature: regressFeature, field },
            })
            continue
          }
          if (field === 'code' && !asciiFixed) {
            const shorthand = findUnicodeShorthand(spec.pattern)
            if (shorthand) {
              context.report({
                node: patternNode,
                messageId: 'unicodeShorthand',
                data: { shorthand },
              })
            }
          }
        }
      }
    }

    return {
      __proto__: null,
      ImportDeclaration(node: AstNode<'ImportDeclaration'>): void {
        if (
          node.source.type === 'Literal' &&
          typeof node.source.value === 'string' &&
          ROLLDOWN_IMPORT_RE.test(node.source.value)
        ) {
          isRolldownFile = true
        }
      },
      Property(node: AstNode<'Property'>): void {
        const key = getPropertyKeyName(node)
        if (
          key &&
          HOOK_NAMES.has(key) &&
          node.value.type === 'ObjectExpression'
        ) {
          const filterObj = findFilterObject(node.value)
          if (filterObj) {
            pendingFilters.push(filterObj)
          }
        }
      },
      ObjectExpression(node: AstNode<'ObjectExpression'>): void {
        if (!hasHandlerProperty(node)) {
          return
        }
        const filterObj = findFilterObject(node)
        if (filterObj) {
          pendingFilters.push(filterObj)
        }
      },
      'Program:exit'(): void {
        if (!isRolldownFile) {
          return
        }
        const seen = new Set<AstNode>()
        for (const filterObj of pendingFilters) {
          if (seen.has(filterObj)) {
            continue
          }
          seen.add(filterObj)
          inspectFilterObject(filterObj)
        }
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line vowen/no-default-export -- oxlint plugin contract
export default rule
