# no-vault-read-guard

Rejects CUA JavaScript evaluation before execution, including browser-only
code and calls through saved app references. The separate reset tool remains
available. Vault previews can contain plaintext secrets, and the evaluator
has no verified output filter that runs before transcript capture.

Rejects direct `op` CLI invocations recognized by the shared shell parser.
It checks every argument after a shell command-evaluation flag and denies commands that combine an
`op` reference with substitution syntax, including quoted text. This
conservative rule requires callers to use a reviewed helper instead.
Use reviewed vowen credential helpers for metadata and protected injection.
The hook does not certify arbitrary scripts, other tools, or OS processes as
safe. It does not redact results after execution.

The hook is global and has no bypass. Tests use synthetic tool inputs and
never read a live vault.
