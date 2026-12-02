# Release manifest revisions are canonical

A release manifest stores its template provenance as a bare, lowercase 40-hex
git SHA. Mutable names such as `latest`, `main`, tags, or ranges resolve before
the manifest is written.

## Enforcement

`.vowen/scripts/check/release-pins-are-canonical.mts` examines every tracked
`publish-bundle-manifest.json`. It rejects a string `templateSha` unless it is a
bare, lowercase 40-hex SHA. Missing manifests and manifests without that field
pass because their required shape belongs to the release builder.

The release builder derives `templateSha` from the committed template revision.
Consumers verify the published manifest and OCI revision before applying its
payload.
