# npm context session

AI Navigator reads npm context when you visit npm in a normal browser tab.
The extension and `pnpm run npm:inventory` use the same inventory collector.
The command retains its fresh-read default.

The extension stores projected fields in `chrome.storage.session` with trusted-context access.
It excludes credentials, payment details, and download URLs.
Worker suspension preserves the session.
Extension reload, extension update, and browser restart clear the session.
Reads and worker startup remove observations older than thirty minutes.

Each observation identifies its source, resource, time, schema recognition, and completeness.
The npm identity endpoint establishes the current account.
A settings page's profile name does not prove the response's authenticated account.
Unbound settings observations remain partial and document-local.
Unobserved billing, team, and version schemas remain explicitly unsupported.

The npm session view shows the account, status, age, pending count, Refresh, and Clear.
`pnpm run chrome:bridge context status` reports status without network reads.
Use `context read` for bounded cached records.
Use `context refresh <tab-id>` to request a bounded crawl in an existing npm tab.
Use `context clear` to invalidate pending results and clear this cache.

Automatic reads stop on authentication, challenge, rate-limit, or transport failures.
Refresh can retry after you resolve the failure.
Cached observations cannot authorize mutations or prove publication.
Staged approval requires an exact positive receipt and an independent registry digest check.

`.vowen/scripts/check/npm-context-boundaries-are-enforced.mts` checks the manifest, projection boundary, and storage limits.
Preflight runs this check.
