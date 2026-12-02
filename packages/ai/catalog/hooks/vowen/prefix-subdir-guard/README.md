# prefix-subdir-guard

`PreToolUse` (`Write`) guard that prevents flat hyphen-prefixed file sprawl (`foo-bar.*`, `foo-car.*`, `foo-baz.*`) when files should be grouped under a subdirectory (`foo/bar.*`, `foo/car.*`, `foo/baz.*`).

## Rules

1. **Existing subdirectory**: blocks creating `dir/foo-bar.ext` when `dir/foo/` already exists.
2. **Bare sibling**: blocks creating `dir/foo-bar.ext` when `dir/foo.ext` already exists.
3. **Flat cluster**: blocks creating a 3rd `dir/foo-*.ext` file when two distinct `foo-*` siblings already exist in `dir/`.

Generic verb/polarity prefixes (`no-`, `prefer-`, `get-`, etc.) are ignored unless `dir/<prefix>/` already exists. Flat-by-contract directories (`.github/workflows/`, `.vowen/scripts/check/`, fixtures, generated tests, snapshots) are exempt.

## Bypass

Include `Allow prefix-subdir bypass` in a recent user turn.
