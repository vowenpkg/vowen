# Environment reads

- Read environment values through the owning package's helper or the approved published SDK when that contract applies. Otherwise, read `process.env` at the process boundary. Preserve each value's type, comparison, and default.
- Read credentials from the configured credential store. Do not replace keychain access with a direct environment read.
- Keep environment writes, updates, and deletions unchanged when changing a read.
- For temporary environment changes, snapshot physical values and restore them after the operation. Do not treat logical overrides as physical values.
- Convert dynamic keys only after confirming that they are strings.
- Keep generated files and dependency-free bootstrap scripts within their existing environment-access contract.
- Check the local script and credential-store implementation before choosing a helper. Do not invent a Vowen-local API when the behavior belongs to the published SDK.
