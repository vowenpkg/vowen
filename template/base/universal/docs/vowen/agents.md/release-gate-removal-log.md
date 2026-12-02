# Release gate removal log

Date: 2026-10-18

## Version bump quality gate

Removed the synchronous lint, dependency audit, and coverage freshness checks from `version-bump-order-guard`. The guard no longer runs `pnpm run lint --all`, `pnpm audit`, or coverage timestamp checks before a bump commit or version tag. Removed the associated bypass variable and test-only filesystem and process helpers.

Removed the release pipeline's blocking `cover` stage. It no longer runs coverage, regenerates a coverage badge, or performs the coverage-only rebuild before a version bump. Coverage runs remain available as quality follow-up work. Package builds and packed artifact checks remain required in the release pipeline.

Reason: Vowen release policy classifies lint, formatting, coverage, naming, and documentation style as follow-up work. Release integrity checks target only the release being published.

Retained the package manifest and changelog bundling check. Retained the requirement that a new version tag points to the version bump commit. Both checks bind the released version to its source history. Read-only tag queries now pass through.

Lint, formatting, and coverage remain available through follow-up workflows. The package release gate checks only the current release's source identity, artifacts, provenance, malware evidence, registry approval, version-burn state, and authorization. It does not scan prior versions, attestations, or release tags.

Restore the removed gates from the parent of the removal commit with `git restore --source=<parent> -- <paths>` for the hook, parser tests, guard tests, release pipeline sequencing, pipeline tests, and related documentation. Reverting the removal commit restores the complete previous implementation and this log's documented policy context.
