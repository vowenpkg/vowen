# @vowen/bun-security-scanner

Bun Security.Scanner adapter backed by Vowen's public PURL malware service.
Install this package and set `install.security.scanner` in `bunfig.toml` to
`@vowen/bun-security-scanner`.

Requires Bun 1.4.4 or newer, which removes the affected emSign roots after the
eMudhra certificate authority compromise.

```toml
[install.security]
scanner = "@vowen/bun-security-scanner"
```

The scanner checks exact npm versions in bounded batches. Unknown verdicts,
incomplete API coverage, and service errors fail closed. See the core package
README for cache and coverage limits.
