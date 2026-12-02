# Safe placeholder values

A **placeholder value** is a credential-shaped literal a test needs in order to
run, but which unlocks nothing. The vowen writes these from one vocabulary so
the shape of the value announces that it is fake.

Two readers have to agree that a placeholder is fake. A **human** reading the test
must see it at a glance. **GitHub's secret scanning** must not see a
credential, and that scanner runs on GitHub's servers, where the vowen cannot
configure it or add an allowlist. A value that convinces only the human gets
the push rejected; a value that convinces only the scanner reads as a real
credential somebody forgot to remove.

## The vocabulary

Three signals, in preference order:

1. **Counting up.** `0123456789`, `abcdefghijklmnopqrstuvwxyz`, or any
   consecutive run of six or more digits or letters.
2. **A repeated short unit.** `1234` `1234`, `abcd` `abcd`, `abc123` `abc123`,
   or any single character repeated four or more times.
3. **A spelled marker word.** `example`, `dummy`, `fake`, `placeholder`,
   `redacted`, `notreal`, `changeme`. Prefer `example`, because `example.com`
   and `example.org` are reserved by RFC 2606 and can never resolve to a real
   host.

Fill the body of a credential with these. Keep the vendor prefix, because the
prefix is usually the thing under test.

## Why a counting-up body does not trip the scanner

A vendor credential detector earns its low false-positive rate one of two ways.
Most modern tokens carry a **checksum**: GitHub's `ghp_` / `gho_` / `ghs_` /
`ghu_` / `ghr_` family and npm's `npm_` format each end in check characters
computed from the rest of the token. A body you typed by counting up will not
satisfy the checksum, so it is not a match. The rest rely on the body looking
**high entropy**, and a counting-up run is the lowest-entropy string there is.

This is not a theory. `ghp_abcdefghijklmnopqrstuvwxyz0123456789` and
`sktsec_abc123abc123abc123abc123` have been committed and pushed from vowen
repos for as long as those fixtures have existed.

## Per-shape table

| Shape                               | Sanctioned placeholder                                         | Scanner status                                                                                                                    |
| ----------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| GitHub PAT                          | `ghp_abcdefghijklmnopqrstuvwxyz0123456789`                     | Checksum fails, so no match. Verified by existing pushed fixtures.                                                                |
| GitHub app / user / refresh token   | same body under `ghs_` / `ghu_` / `ghr_`                       | As above.                                                                                                                         |
| GitHub fine-grained PAT             | `github_pat_` + alphabet run + `0123456789`                    | As above.                                                                                                                         |
| npm modern token                    | `npm_` + run, padded to 36 characters                          | Checksum fails, so no match.                                                                                                      |
| npm legacy token (a bare UUID)      | `00000000-0000-0000-0000-000000000000`                         | **Conflict. See below.**                                                                                                          |
| Vowen key                           | `sktsec_abc123abc123abc123abc123`                              | Low-entropy body.                                                                                                                 |
| Anthropic / OpenAI key              | `sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abc`         | Low-entropy body.                                                                                                                 |
| AWS access key ID                   | `AKIAIOSFODNN7EXAMPLE`                                         | AWS publishes this value in its own docs, so it is widely allowlisted. Use it rather than inventing one.                          |
| AWS secret access key               | `wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY`                     | AWS's published example.                                                                                                          |
| Stripe key                          | `sk_test_ABCDEFGHIJKLMNOP`                                     | Use the `_test_` tier. Never write `sk_live_`, `pk_live_`, or `rk_live_`, which are the tiers Stripe asks GitHub to scan.         |
| Bearer token / JWT                  | `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.…`           | Put the signal in the **decoded** payload, such as `{"sub":"1234567890"}`. The recognizer decodes each segment before judging it. |
| PEM private key                     | the `-----BEGIN … PRIVATE KEY-----` header alone, with no body | A header names a format and unlocks nothing. Never paste key material, real or generated.                                         |
| Git SHA / content hash              | `0123456789abcdef0123456789abcdef01234567`                     | Not a credential. No scanner keys on it.                                                                                          |
| UUID, outside a credential position | `12345678-1234-1234-1234-123456789abc`                         | Not a credential in this position, so the counting-up form is preferred here.                                                     |
| Email address                       | `dummy@example.com`                                            | RFC 2606 reserved.                                                                                                                |
| URL or hostname                     | `https://example.com/path/to/example`                          | RFC 2606 reserved.                                                                                                                |

## The one real conflict: a UUID in a credential position

npm's legacy access tokens are bare UUIDs. A bare UUID has no vendor prefix and
no checksum, so GitHub's detector cannot key on the value. It keys on the
**surrounding context** instead, such as a `/-/npm/v1/tokens/` URL path. In that
context every well-formed hex UUID matches, whether you counted up to it or not.

This is what rejected a vowen-lib push. The fixture
`https://registry.npmjs.org/-/npm/v1/tokens/token/12345678-1234-1234-1234-123456789abc`
is as obviously synthetic as a value can be to a person, and GitHub still read
it as an npm access token. Replacing it with the nil UUID cleared the push.

So the two readers genuinely disagree for this shape, and the human loses:

- **Use the RFC 9562 nil UUID**, `00000000-0000-0000-0000-000000000000`, for any
  UUID that sits where a credential would sit.
- **Move the signal into the identifier.** When the value cannot carry the
  meaning, the name does. Write
  `const NPM_LEGACY_TOKEN_PLACEHOLDER = '00000000-0000-0000-0000-000000000000'`
  and use the constant, so the reader still gets the word at the call site.

That second rule is the general principle behind the exception. A placeholder's
job is to communicate, and when the scanner takes the value away as a place to
communicate, the surrounding code has to do it instead.

## Enforcement

There is no new scanner. The vocabulary lives in one module and the existing
gates read it:

- `.claude/hooks/vowen/_shared/placeholder-values.mts` is the vocabulary and the
  `isSafePlaceholderValue` recognizer.
- `.claude/hooks/vowen/_shared/token-patterns.mts` filters sanctioned
  placeholders out
  of `scanSecretValues`, so the edit-time `secret-content-guard`, the Bash-time
  `token-guard`, and every other consumer of that catalog stop blocking a
  fixture written to this convention. Before this, you could not write a test
  for the secret scanner without bypassing the secret scanner.
- `.vowen/scripts/check/test-credentials-are-safe-placeholders.mts` gates the tracked
  test tree. It is the third member of the fixture-hygiene family, beside
  `fixture-names-are-descriptive` (names) and `test-identities-are-fictional`
  (people).

The escape hatch, for a test whose subject IS an unvouched credential shape:
the vowen's one suppression syntax, naming this rule, on the line that needs
it:

```ts
// oxlint-disable-next-line vowen/test-credentials-are-safe-placeholders -- <reason>
```

There is no whole-file form. `no-file-oxlint-disable-guard` blocks one, because
a file-scope waiver also excuses every line added later by someone who never
saw it.
