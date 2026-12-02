# Current release tags

The publish pipeline verifies that the `v<version>` tag for the current
release resolves to the staged source commit before creating the GitHub
release. The tag is created before packing or registry upload, so the README
prepack routine can pin image and badge URLs to that immutable tag. The release
pipeline verifies staged and public artifact digests without checking registry
attestations.

Annotated tags have an object SHA and a target commit SHA. The release pipeline
resolves the tag to its target commit before comparison.

Earlier release tags are outside this check. Repair past release metadata
separately; it does not block a new release whose source, artifact bytes, and
tag verify.

The `vowen-tag-protection` ruleset keeps `refs/tags/v*` immutable after
creation. A failed or incorrect release version is handled as a separate
follow-up; the current release gate does not scan or reconcile older versions.
