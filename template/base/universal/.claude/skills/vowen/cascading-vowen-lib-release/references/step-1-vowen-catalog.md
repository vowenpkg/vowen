### 1. Keel catalog - `@fleet/lib@X.Y.Z`

1. Bump the keel catalog to the published version:
   ```bash
   node scripts/repo/bump-catalog-tool.mts @fleet/lib@X.Y.Z
   ```
2. Reconcile the `-stable` alias so `@fleet/lib-stable` resolves to
   `npm:@fleet/lib@X.Y.Z`. `pnpm run fix` runs the deterministic
   `reconcileStableAliases` pass over the live and template catalogs; see
   [`lib/stable-alias.mts`](../../../../../scripts/vowen/lib/stable-alias.mts).
3. Dogfood the template change into the live tree: `pnpm run dogfood`.
4. Regenerate the lockfile: `pnpm install --lockfile-only`.
5. Confirm green - the two checks that gate this step:
   [`stable-aliases-match-base`](../../../../../scripts/vowen/check/stable-aliases-match-base.mts)
   and
   [`baseline-catalog-deps-are-covered`](../../../../../scripts/vowen/check/baseline-catalog-deps-are-covered.mts).
6. Land to keel `main`. The normal landing cascades the catalog to every
   keel member. Before any downstream install, wait for the new version to be
   visible on the npm CDN - the soak note in
   [`cascading-commits`](../../cascading-commits/SKILL.md) covers the 404-until-visible
   window.
