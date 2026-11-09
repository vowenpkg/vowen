/**
 * @file In tooling trees, require published package owners to use their stable
 *   package alias and block relative imports into local `src/`. Private
 *   packages without a published stable alias are not assigned one.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '../../../../../scripts/vowen/paths/normalize.mts'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule-types.mts'

/**
 * Additional packages that this repository deliberately imports through
 * `-stable` aliases. The owning package is detected from its nearest
 * package.json below, so it does not need to be listed here.
 */
export const STABLE_ALIASED_PACKAGES: readonly string[] = []

/**
 * Walk up from `startDir` to find the nearest `package.json` and return its
 * `name` field, or undefined if none is found / it has no name.
 */
function findOwnedPackageName(startDir: string): string | undefined {
  let dir = startDir
  // Stop at filesystem root.
  while (dir && dir !== path.dirname(dir)) {
    const pkgPath = path.join(dir, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
        if (pkg.private !== true && typeof pkg.name === 'string' && pkg.name) {
          return pkg.name
        }
      } catch {
        // Unreadable / malformed package.json — keep walking up.
      }
    }
    dir = path.dirname(dir)
  }
  return undefined
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'In a tooling tree, import a published repo-owned package via its stable alias, not its bare name.',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      preferStable:
        '`{{specifier}}` imports `{{owned}}` by name in a tooling tree; use the `{{owned}}-stable` alias: `{{fixed}}`.',
      noRelativeSrc:
        '`{{specifier}}` reaches into src/; import the package-owned runtime subpath instead.',
    },
    schema: [],
  },

  create(context: RuleContext) {
    const filename = context.filename ?? context.getFilename?.() ?? ''
    const normalizedFilename = normalizePath(filename)
    // Only enforce on the TOOLING trees. Test files in them are exempt, since
    // a fixture may intentionally reference the bare name.
    //
    // `.git-hooks/` and `.claude/skills/` carry the identical hazard and were
    // missing: a git hook runs at commit/push time and a skill's `run.mts`
    // runs as tooling, so in the repo that OWNS the package both resolve the
    // bare specifier to a work-in-progress local `src/`. 28 such imports sat
    // in those two trees while the rule reported clean.
    //
    // Anchored at start-of-string as well as after a slash so a relative
    // filename (`scripts/foo.mts`, what the rule tester passes) is in scope
    // alongside an absolute one.
    if (
      !/(?:^|\/)(?:\.claude\/(?:hooks|skills)|\.git-hooks|scripts)\//.test(
        normalizedFilename,
      ) ||
      /(?:^|\/)release-kit\/payload\/scripts\//.test(normalizedFilename) ||
      /\/test\//.test(normalizedFilename) ||
      /\.test\.(?:[mc]?[jt]s)$/.test(normalizedFilename)
    ) {
      return {}
    }

    const rawOwned = findOwnedPackageName(path.dirname(normalizedFilename))
    // An owned name that is itself a `-stable` alias target shouldn't happen,
    // but guard anyway. A repo with no owned name still enforces the aliased
    // set below.
    const owned =
      rawOwned && !rawOwned.endsWith('-stable') ? rawOwned : undefined

    // The package a specifier must reach through its `-stable` alias, or
    // undefined when it may be imported by its bare name here.
    const aliasedPackageFor = (raw: string): string | undefined => {
      if (owned && (raw === owned || raw.startsWith(`${owned}/`))) {
        return owned
      }
      for (
        let i = 0, { length } = STABLE_ALIASED_PACKAGES;
        i < length;
        i += 1
      ) {
        const pkg = STABLE_ALIASED_PACKAGES[i]!
        if (raw === pkg || raw.startsWith(`${pkg}/`)) {
          return pkg
        }
      }
      return undefined
    }

    const checkSpecifier = (
      node: AstNode<
        'ImportDeclaration' | 'ExportNamedDeclaration' | 'ExportAllDeclaration'
      >,
      raw: string,
    ): void => {
      if (!node.source) {
        return
      }
      // A relative import that climbs (one or more `../`) into a `src/` tree —
      // e.g. `../../src/packages/read.ts`. From a scripts/ or hooks/ file this
      // is a reach into the repo's unvalidated source. Layout-independent: we match the
      // climb-then-`src/` shape rather than resolving against a package root
      // (the file is already known to be under scripts/ or .claude/hooks/).
      if (/^(?:\.\.\/)+src\//.test(raw)) {
        context.report({
          node,
          messageId: 'noRelativeSrc',
          data: { specifier: raw },
        })
        return
      }
      const pkg = aliasedPackageFor(raw)
      if (!pkg) {
        return
      }
      // Build the `-stable` form: insert `-stable` after the package name,
      // before any subpath.
      const subpath = raw === pkg ? '' : raw.slice(pkg.length)
      const fixed = `${pkg}-stable${subpath}`
      context.report({
        node,
        messageId: 'preferStable',
        data: { specifier: raw, owned: pkg, fixed },
        fix(fixer: RuleFixer) {
          // node.source is the string literal; replace its raw text including
          // quotes to preserve the original quote style.
          const source = node.source!
          const quote = source.raw?.[0] ?? "'"
          return fixer.replaceText(source, `${quote}${fixed}${quote}`)
        },
      })
    }

    return {
      ImportDeclaration(node: AstNode<'ImportDeclaration'>) {
        if (node.source?.type === 'Literal') {
          checkSpecifier(node, String(node.source.value))
        }
      },
      ExportNamedDeclaration(node: AstNode<'ExportNamedDeclaration'>) {
        if (node.source?.type === 'Literal') {
          checkSpecifier(node, String(node.source.value))
        }
      },
      ExportAllDeclaration(node: AstNode<'ExportAllDeclaration'>) {
        if (node.source?.type === 'Literal') {
          checkSpecifier(node, String(node.source.value))
        }
      },
    }
  },
}

export default rule
