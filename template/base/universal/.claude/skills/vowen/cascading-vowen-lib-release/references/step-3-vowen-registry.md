### 3. keel-registry - the root AND the `registry` package

1. Update keel-lib and keel-packageurl-js to their newly published versions.
2. Update the registry `manifest.json` purl entry for
   `@fleet-registry/packageurl-js` to the new version - a stale manifest entry is
   exactly what the release-cascade graph's `registry-manifest-entry` obligation
   guards against.
3. Release `keel-registry/registry` through the same
   release-pipeline → publish-pipeline → staged-approve flow as step 2.
