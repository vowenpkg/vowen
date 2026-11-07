/* @file Require normalization before separator-sensitive path operations. */

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import {
  createPathSubjectFacts,
  hasPathSubjectEvidence,
  isKnownPathCall,
  isPathSubject,
  isPathSubjectNormalized,
} from '../../../../../scripts/vowen/check/paths/path-subject.mts'

import type { PathSubjectFacts } from '../../../../../scripts/vowen/check/paths/path-subject.mts'

import type {
  AstNode,
  RuleContext,
  RuleFixer,
  RuleScope,
} from '../../lib/rule-types.mts'

// Names of normalizing call targets — an assignment from one of these proves
// the variable is already normalized.
const NORMALIZE_CALLEE_NAMES: ReadonlySet<string> = new Set([
  'normalizePath',
  'toUnixPath',
])

// String method calls that indicate a path-separator-sensitive operation.
const PATH_STRING_METHODS: ReadonlySet<string> = new Set([
  'endsWith',
  'includes',
  'split',
  'startsWith',
])

// Regex method calls on the RECEIVER side (/re/.test(pathVar)) — the path is
// the argument. Only fires when the receiver regex is a separator pattern.
const RECEIVER_REGEX_METHODS: ReadonlySet<string> = new Set(['exec', 'test'])

// The three dual-separator regex patterns (matched against node.regex.pattern).
// require-regex-comment: dual-separator and lone-backslash patterns for path matching.
const SEPARATOR_PATTERNS: ReadonlySet<string> = new Set([
  '[/\\\\]',
  '[\\\\/]',
  '\\\\',
])

// require-regex-comment: separator-prefixed literal — '/', '/dist/',
// '/.gitmodules', or a backslash-led Windows form. A comparison against any
// separator-anchored string is separator-sensitive, not just the bare '/'.
const SEPARATOR_PREFIX_RE = /^[/\\]/

// Keel tooling tiers where `@fleet/lib-stable` is always resolvable
// (hooks + git-hooks declare it as a dependency; scripts run from the repo
// root where it is installed). A file in these trees with no socket import of
// its own still gets the autofix, defaulted to lib-stable — the never-strand
// invariant holds because the package is guaranteed present there.
// require-regex-comment: path prefixes of the keel tooling tiers.
const LIB_STABLE_TIER_RE = /(?:^|\/)(?:\.claude\/hooks|\.git-hooks|scripts)\//

function isSeparatorStringLiteral(node: AstNode | undefined): boolean {
  if (!node || node.type !== 'Literal' || typeof node.value !== 'string') {
    return false
  }
  return SEPARATOR_PREFIX_RE.test(node.value)
}

function isSeparatorRegexLiteral(node: AstNode): boolean {
  if (!node || node.type !== 'Literal' || !('regex' in node)) {
    return false
  }
  const pattern = node.regex.pattern ?? ''
  return SEPARATOR_PATTERNS.has(pattern) || pattern.includes('\\/')
}

function getIdentifierName(node: AstNode | undefined): string | undefined {
  if (!node) {
    return undefined
  }
  if (node.type === 'Identifier') {
    return node.name as string
  }
  return undefined
}

/**
 * The path-like identifier one separator-sensitive call puts at risk: the node
 * the fixer wraps and the name the message quotes.
 */
interface PathSubject {
  node: AstNode
  name: string
}

type RuleBinding = NonNullable<ReturnType<RuleScope['set']['get']>>
type BindingKey = RuleBinding | string

interface PathCandidate extends PathSubject {
  readonly binding: BindingKey
  readonly call: AstNode<'CallExpression'>
  readonly messageId: 'normalizeBeforeRegexMatch' | 'normalizeBeforeStringSep'
  readonly position: number
}

/**
 * The subject of a `/separator/.test(x)` or `.exec(x)` call — the ARGUMENT,
 * because the regex sits on the receiver side. `undefined` when the receiver is
 * not a separator regex, so an unrelated `/foo/.test(filePath)` stays quiet.
 */
function separatorRegexSubject(
  node: AstNode<'CallExpression'>,
  receiver: AstNode,
): PathSubject | undefined {
  if (!isSeparatorRegexLiteral(receiver)) {
    return undefined
  }
  const arg0 = node.arguments?.[0]
  const argName = getIdentifierName(arg0)
  if (!argName) {
    return undefined
  }
  return { name: argName, node: arg0! }
}

/**
 * The subject of a separator string op such as `filePath.split('/')` — the
 * RECEIVER. `undefined` when the receiver name is not path-like or the argument
 * is not a separator-anchored literal.
 */
function separatorStringSubject(
  node: AstNode<'CallExpression'>,
  receiver: AstNode,
): PathSubject | undefined {
  const receiverName = getIdentifierName(receiver)
  if (!receiverName) {
    return undefined
  }
  if (!isSeparatorStringLiteral(node.arguments?.[0])) {
    return undefined
  }
  return { name: receiverName, node: receiver }
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Normalize a path-like variable with `normalizePath` before matching, splitting, or testing it against separators.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      normalizeBeforeRegexMatch:
        "Path-like '{{name}}' in a regex match; wrap in `normalizePath({{name}})` from @fleet/lib/paths/normalize.",
      normalizeBeforeStringSep:
        "Path-like '{{name}}' in a separator op; wrap in `normalizePath({{name}})` from @fleet/lib/paths/normalize.",
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = normalizePath(
      context.filename ?? context.getFilename?.() ?? '',
    )
    if (/\/paths\/normalize\.[mc]?[jt]s$/.test(filename)) {
      return {}
    }

    const sourceCode = context.getSourceCode
      ? context.getSourceCode()
      : context.sourceCode
    const factsByBinding: Map<BindingKey, PathSubjectFacts> = new Map()
    const normalizeCallBindings: Set<BindingKey> = new Set()
    const pathCallBindings: Set<BindingKey> = new Set()
    const pathCandidates: PathCandidate[] = []
    const pathModuleBindings: Set<BindingKey> = new Set()
    const urlPathCallBindings: Set<BindingKey> = new Set()

    // Import-insertion state for the fixer. The wrap alone would strand an
    // undefined `normalizePath` reference (the incident that demoted this
    // rule to detection-only), so every fix carries the import with it:
    //   - `lastImportNode`     — insertion anchor, after the final import.
    //   - `hasNormalizeImport` — a `normalizePath` named import already lands.
    //   - `importPkg`          — which package family the FILE already uses;
    //     when it imports neither, the fix is withheld entirely rather than
    //     guessing a package the resolver might not find.
    //   - `importFixQueued`    — only the first fix in a pass inserts the
    //     import; later same-pass fixes just wrap (oxlint re-runs fix passes,
    //     and a second insert at the same anchor would duplicate the import).
    let lastImportNode: AstNode | undefined
    let hasNormalizeImport = false
    let importPkg: string | undefined
    let importFixQueued = false
    // Tier fallback ranks BELOW any observed socket import — a file's own
    // imports always pick its package family.
    const tierPkg = LIB_STABLE_TIER_RE.test(filename)
      ? '@fleet/lib-stable'
      : undefined

    function getBinding(node: AstNode<'Identifier'>): BindingKey {
      let scope: RuleScope | null = sourceCode.getScope(node)
      while (scope) {
        const binding = scope.set.get(node.name)
        if (binding) {
          return binding
        }
        scope = scope.upper
      }
      return `unbound:${node.name}`
    }

    function getFacts(binding: BindingKey): PathSubjectFacts {
      let facts = factsByBinding.get(binding)
      if (!facts) {
        facts = createPathSubjectFacts()
        factsByBinding.set(binding, facts)
      }
      return facts
    }

    function trackPathImport(source: string, spec: AstNode): void {
      if (source === 'node:path' || source === 'path') {
        if (
          spec.type === 'ImportDefaultSpecifier' ||
          spec.type === 'ImportNamespaceSpecifier'
        ) {
          pathModuleBindings.add(getBinding(spec.local))
          return
        }
        if (spec.type === 'ImportSpecifier') {
          const importedName =
            spec.imported.type === 'Identifier'
              ? spec.imported.name
              : String(spec.imported.value)
          if (isKnownPathCall(importedName, 'node:path')) {
            pathCallBindings.add(getBinding(spec.local))
          }
        }
        return
      }
      if (source === 'node:url' && spec.type === 'ImportSpecifier') {
        const importedName =
          spec.imported.type === 'Identifier'
            ? spec.imported.name
            : String(spec.imported.value)
        if (isKnownPathCall(importedName, 'node:url')) {
          urlPathCallBindings.add(getBinding(spec.local))
        }
      }
    }

    function trackImport(node: AstNode<'ImportDeclaration'>): void {
      lastImportNode = node
      const source: string = node.source?.value ?? ''
      if (source.startsWith('@fleet/lib-stable/')) {
        importPkg = '@fleet/lib-stable'
      } else if (
        source.startsWith('@fleet/lib/') &&
        importPkg !== '@fleet/lib-stable'
      ) {
        importPkg = '@fleet/lib'
      }
      const specs: AstNode[] = node.specifiers ?? []
      for (let i = 0, { length } = specs; i < length; i += 1) {
        const spec = specs[i]!
        trackPathImport(source, spec)
        if (spec.type === 'ImportSpecifier') {
          const importedName =
            spec.imported.type === 'Identifier'
              ? spec.imported.name
              : String(spec.imported.value)
          if (
            source.includes('/paths/normalize') &&
            NORMALIZE_CALLEE_NAMES.has(importedName)
          ) {
            normalizeCallBindings.add(getBinding(spec.local))
          }
          if (spec.local.name === 'normalizePath') {
            hasNormalizeImport = true
          }
        }
      }
    }

    // Build the fix for one finding: wrap `subject`, an Identifier node, in
    // `normalizePath(…)`, plus the import insertion when the file needs one.
    // Returns undefined when the file gives the fixer no safe import anchor
    // or package choice — the finding stays report-only there.
    function makeFix(
      subject: AstNode,
      name: string,
    ): NonNullable<Parameters<RuleContext['report']>[0]['fix']> | undefined {
      const pkg = importPkg ?? tierPkg
      if (!hasNormalizeImport && (!lastImportNode || !pkg)) {
        return undefined
      }
      return (fixer: RuleFixer) => {
        const wrap = fixer.replaceText(subject, `normalizePath(${name})`)
        if (hasNormalizeImport || importFixQueued) {
          return wrap
        }
        importFixQueued = true
        return [
          fixer.insertTextAfter(
            lastImportNode!,
            `\nimport { normalizePath } from '${pkg}/paths/normalize'`,
          ),
          wrap,
        ]
      }
    }

    function isNormalizeCall(node: AstNode | null | undefined): boolean {
      if (!node || node.type !== 'CallExpression') {
        return false
      }
      const callee = node.callee
      if (callee?.type === 'Identifier') {
        return (
          normalizeCallBindings.has(getBinding(callee)) ||
          (getBinding(callee) === `unbound:${callee.name}` &&
            NORMALIZE_CALLEE_NAMES.has(callee.name))
        )
      }
      return false
    }

    function isPathCall(node: AstNode | null | undefined): boolean {
      if (!node || node.type !== 'CallExpression') {
        return false
      }
      const callee = node.callee
      if (callee?.type === 'Identifier') {
        const binding = getBinding(callee)
        return pathCallBindings.has(binding) || urlPathCallBindings.has(binding)
      }
      if (
        callee?.type !== 'MemberExpression' ||
        callee.object.type !== 'Identifier' ||
        callee.property.type !== 'Identifier' ||
        !pathModuleBindings.has(getBinding(callee.object))
      ) {
        return false
      }
      return isKnownPathCall(callee.property.name as string, 'node:path')
    }

    function recordBindingWrite(
      bindingNode: AstNode | null | undefined,
      value: AstNode | null | undefined,
      position: number,
    ): void {
      if (bindingNode?.type !== 'Identifier') {
        return
      }
      const facts = getFacts(getBinding(bindingNode))
      facts.resets.push(position)
      if (isPathCall(value) || isNormalizeCall(value)) {
        facts.pathEvidence.push(position)
      }
      if (isNormalizeCall(value)) {
        facts.normalizedAssignments.push(position)
      }
    }

    function recordPathCallArguments(node: AstNode<'CallExpression'>): void {
      if (!isPathCall(node)) {
        return
      }
      for (const argument of node.arguments ?? []) {
        if (argument.type === 'Identifier') {
          getFacts(getBinding(argument)).pathEvidence.push(node.range[0])
        }
      }
    }

    function recordNormalizeCallArguments(
      node: AstNode<'CallExpression'>,
    ): void {
      if (!isNormalizeCall(node)) {
        return
      }
      const argument = node.arguments?.[0]
      if (argument?.type === 'Identifier') {
        const facts = getFacts(getBinding(argument))
        facts.pathEvidence.push(node.range[0])
        facts.normalizedCalls.push({
          position: node.range[0],
          proximity: node.loc.start.line,
        })
      }
    }

    function isCandidatePath(candidate: PathCandidate): boolean {
      const facts = factsByBinding.get(candidate.binding)
      if (!facts) {
        return isPathSubject(candidate.name)
      }
      return isPathSubject(candidate.name, {
        hasPathProvenance: hasPathSubjectEvidence(facts, candidate.position),
      })
    }

    function isCandidateNormalized(candidate: PathCandidate): boolean {
      const facts = factsByBinding.get(candidate.binding)
      if (!facts) {
        return false
      }
      return isPathSubjectNormalized(
        facts,
        candidate.position,
        candidate.node.loc.start.line,
      )
    }

    function reportCandidates(): void {
      for (let i = 0, { length } = pathCandidates; i < length; i += 1) {
        const candidate = pathCandidates[i]!
        if (!isCandidatePath(candidate) || isCandidateNormalized(candidate)) {
          continue
        }
        const fix = makeFix(candidate.node, candidate.name)
        context.report({
          node: candidate.call,
          messageId: candidate.messageId,
          data: { name: candidate.name },
          ...(fix ? { fix } : {}),
        })
      }
    }

    return {
      ImportDeclaration(node: AstNode<'ImportDeclaration'>) {
        trackImport(node)
      },

      VariableDeclarator(node: AstNode<'VariableDeclarator'>) {
        recordBindingWrite(node.id, node.init, node.range[0])
      },

      AssignmentExpression(node: AstNode<'AssignmentExpression'>) {
        recordBindingWrite(node.left, node.right, node.range[0])
      },

      CallExpression(node: AstNode<'CallExpression'>) {
        recordPathCallArguments(node)
        recordNormalizeCallArguments(node)
        const callee = node.callee
        if (callee?.type !== 'MemberExpression') {
          return
        }
        const method =
          callee.property.type === 'Identifier' ? callee.property.name : ''
        const receiver = callee.object

        // --- /separator-regex/.test(pathVar) / .exec(pathVar) ----------------
        if (RECEIVER_REGEX_METHODS.has(method)) {
          const subject = separatorRegexSubject(node, receiver)
          if (subject && subject.node.type === 'Identifier') {
            pathCandidates.push({
              ...subject,
              binding: getBinding(subject.node),
              call: node,
              messageId: 'normalizeBeforeRegexMatch',
              position: subject.node.range[0],
            })
          }
          return
        }

        // --- String separator methods: .split('/') / .startsWith('/') etc. ---
        if (PATH_STRING_METHODS.has(method)) {
          const subject = separatorStringSubject(node, receiver)
          if (subject && subject.node.type === 'Identifier') {
            pathCandidates.push({
              ...subject,
              binding: getBinding(subject.node),
              call: node,
              messageId: 'normalizeBeforeStringSep',
              position: subject.node.range[0],
            })
          }
        }
      },

      'Program:exit'() {
        reportCandidates()
      },
    }
  },
}

// Oxlint plugin contract requires default-exported rule object.
// oxlint-disable-next-line keel/no-default-export -- oxlint plugin contract
export default rule
