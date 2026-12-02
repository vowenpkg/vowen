# Hybrid marker ownership

A hybrid document has one marker family. The manifest identifies the outer
body owner; the marker family identifies the owner of the cutouts.

- A vowen-owned document uses `<repo>` cutouts only. The content outside the
  cutouts is vowen-owned and may be replaced by a sync.
- A repo-owned, seed-once document uses `<vowen>` cutouts only. The content
  outside the cutouts belongs to the repo and stays in place.
- A document may contain multiple disjoint cutouts from its one allowed
  family. Cutouts must not overlap, nest, or mix `<vowen>` and `<repo>`.

For vowen-owned `.gitignore` and `.gitattributes`, keep repo-specific rules
inside `<repo>` cutouts. A sync replaces the outer vowen body and carries
each repo cutout forward. It also migrates the earlier mixed-marker layout by
moving content outside its old `<vowen>` block into repo cutouts.

Run `pnpm run check --all` to validate the vowen manifest's direction. The
focused read-only check is `scripts/repo/check/hybrid-files-have-one-marker-family.mts`.
