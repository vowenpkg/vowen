# @vowen/aube-security-scanner

Aube adapter for Bun's Security.Scanner contract. Configure
`securityScanner: "@vowen/aube-security-scanner"` in `aube-workspace.yaml`.
It shares the Vowen scanner core and verdict behavior with the Bun adapter.

This scanner requires Aube 2.9.0 or newer, which includes the updated
`webpki-root-certs` trust bundle following the eMudhra certificate authority
compromise. Require that version in the consuming workspace's root
`package.json`, and enable strict engine checks in `aube-workspace.yaml`:

```json
{
  "engines": {
    "aube": ">=2.9.0",
    "node": "^22.23.4 || ^24.22.1 || >=26.12.1"
  }
}
```

```yaml
engineStrict: true
```

The Node requirement applies to Aube's scanner bridge. The scanner package
also declares this Node range in its own manifest.

```yaml
securityScanner: '@vowen/aube-security-scanner'
```
