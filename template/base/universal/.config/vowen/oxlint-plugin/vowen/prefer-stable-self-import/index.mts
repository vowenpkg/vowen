/**
 * @file In the tooling trees (`scripts/`, `.claude/hooks/`, `.claude/skills/`,
 *   `.git-hooks/`), forbid importing the keel package that the current repo
 *   OWNS by its bare name — require the `-stable` alias instead. Why: a keel
 *   repo that publishes `@fleet/<X>` resolves the bare
 *   `@fleet/<X>` specifier to its own local `src/` (workspace link),
 *   which is work-in-progress and may be mid-edit / broken. Build scripts and
 *   git-hooks must run against a KNOWN-GOOD published copy, so the keel pins a
 *   `@fleet/<X>-stable` catalog alias (`npm:@fleet/<X>@<last
 *   published>`). Tooling imports the `-stable` alias; only the package's own
 *   source consumers use the bare name. Concrete failure this prevents:
 *   keel-lib's git-hooks imported `@fleet/lib/logger/default`
 *   (bare). In keel-lib that resolves to local `src/`, so during a version
 *   straddle the subpath didn't exist yet and every commit threw
 *   `ERR_PACKAGE_PATH_NOT_EXPORTED`. The `-stable` alias would have resolved to
 *   the published package that has the subpath. Scope: files under
 *   `**∕scripts/**`, `**∕.claude/hooks/**`, `**∕.claude/skills/**`, or
 *   `**∕.git-hooks/**` - every tree whose code runs as tooling rather than as
 *   the package's own source. The owned package name is read from the nearest
 *   ancestor `package.json` `name` field (walk-up from the linted file). Flags
 *   that package, PLUS every package in STABLE_ALIASED_PACKAGES — the keel
 *   packages that ship a `-stable` alias, which tooling reaches through the
 *   alias in every repo, owner or not. A package with no alias
 *   (`@fleet/odai`) stays bare: demanding one would name a specifier
 *   that cannot resolve. Autofix: rewrite the specifier's package segment from
 *   `@scope/name` to `@scope/name-stable`, preserving the subpath:
 *   `@fleet/lib/logger/default` →
 *   `@fleet/lib-stable/logger/default`. ALSO flags a relative import
 *   that reaches into the repo's own `src/` tree (e.g.
 *   `../../src/packages/read.ts`) from a tooling tree — same
 *   unpublished-vs-published hazard, just spelled as a relative path instead of
 *   the bare package name. 2026-06-04: a post-build script imported
 *   `../../src/packages/read.ts` during the 6.0.7 straddle; the bundler choked
 *   on the source's extensionless imports. No autofix for the relative form
 *   (the src→stable subpath mapping isn't mechanical); the message points at
 *   the `-stable` equivalent. Per
 *   https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
 *   — give scripted/AI-driven tooling a deterministic, published dependency
 *   surface rather than a moving local-src target, so generated edits build
 *   against a stable contract.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { normalizePath } from '@fleet/lib-stable/paths/normalize'

import type { AstNode, RuleContext, RuleFixer } from '../../lib/rule-types.mts'

/**
 * The packages the keel reaches through a `-stable` alias. Verified against
 * usage in this tree: lib (10025 imports), packageurl-js (38), sdk (36),
 * registry (15), build-infra (2).
 *
 * `-stable` is not a published name. It is an npm alias a manifest declares
 * (`"@fleet/lib-stable": "npm:@fleet/lib@6.7.0"`), so
 * `node_modules/@fleet/lib-stable` reports `@fleet/lib` as
 * its own name. The set is listed rather than derived from installed
 * dependencies because a repo can legitimately import an alias it has not
 * installed locally — `registry-stable` has 15 uses here with no
 * `node_modules` entry.
 */
export const STABLE_ALIASED_PACKAGES: readonly string[] = [
  '@fleet-registry/packageurl-js',
  '@fleet/build-infra',
  '@fleet/lib',
  '@fleet/registry',
  '@fleet/sdk',
]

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
        if (typeof pkg.name === 'string' && pkg.name) {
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
        'In a tooling tree (scripts/, .claude/hooks/, .claude/skills/, .git-hooks/), import the repo-owned keel package via its `-stable` alias, not the bare name (the bare name resolves to local src).',
      category: 'Best Practices',
      recommended: true,
    },
    fixable: 'code',
    messages: {
      preferStable:
        '`{{specifier}}` imports `{{owned}}` by name in a tooling tree; use the `{{owned}}-stable` alias: `{{fixed}}`.',
      noRelativeSrc:
        '`{{specifier}}` reaches into src/; import the `-stable` subpath `@fleet/<owned>-stable/<subpath>` instead.',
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
