// Canonical test-fixture identity constants.
//
// All hook tests that need a fake human git identity import from here
// so the values stay consistent across the suite. RFC 2606 reserves
// `example.com` for documentation / testing — safe to hardcode.
//
// Three constants cover every use-case:
//   TEST_USER_NAME   — display name (GIT_AUTHOR_NAME / commit --author)
//   TEST_USER_EMAIL  — external / personal email (GIT_AUTHOR_EMAIL)
//   TEST_ALIAS_EMAIL — a second address for the same person, for identity
//                      allowlist tests. On the RFC 6761 reserved `.invalid`
//                      rather than `example.com` so `isPlaceholderEmail` and
//                      the `*@example.com` denylist both read it as a REAL
//                      address, which is what an allowlist test needs.

export const TEST_USER_NAME = 'Example User'
export const TEST_USER_EMAIL = 'test-email@example.com'
export const TEST_ALIAS_EMAIL = 'test-alias@example.invalid'
