/*
 * @file The rule that test fixtures name FICTIONAL people, and the scan for
 *   the ones that do not.
 *
 *   A test that asserts on a real maintainer's login reads as a real account's
 *   behaviour rather than a fixture's, greps against live people, and puts a
 *   personal identifier into a public committed surface - the same objection
 *   `public-surface-hygiene` makes to a real customer or repo name.
 *
 *   The REAL identities are never written down here. They are derived at run
 *   time from the checkout's own git identity, because a committed deny list of
 *   real logins would itself be the violation this rule exists to stop.
 *
 *   The fictional set is conventional, not invented: `octocat` is GitHub's own
 *   placeholder account and is already the vowen's habit, with `example-user`
 *   beside it for a second actor.
 */

/**
 * The fictional logins a fixture may name, best first.
 *
 * `octocat` is GitHub's published placeholder, so a reader recognises it as a
 * stand-in on sight and no scan can confuse it for a live account.
 */
export const FICTIONAL_LOGINS: readonly string[] = [
  'octocat',
  'example-user',
  'example-org',
  'example-bot',
]

/**
 * The fictional DISPLAY names a fixture may name, best first.
 *
 * `John Doe` and `Jane Doe` are the placeholder names every English-speaking
 * reader already parses as a stand-in, so a fixture using one cannot be read as
 * a statement about a live person. The `Example ...` pair covers a second and
 * third actor when a fixture needs more than two.
 */
export const FICTIONAL_PERSON_NAMES: readonly string[] = [
  'John Doe',
  'Jane Doe',
  'Example User',
  'Example Person',
  'Example Maintainer',
  // The committer identity a throwaway git fixture stamps its commits with.
  // Self-describing, and already the name across the git-fixture suites.
  'Fixture Me',
]

/**
 * The email domains a fixture may send to, best first.
 *
 * Every one is RESERVED and can never be registered: `example.com`,
 * `example.org`, and `example.net` by RFC 2606, and `example`, `invalid`,
 * `localhost`, and `test` by RFC 6761. So a fixture address at one of them
 * cannot reach a real mailbox, which is the whole property that makes it safe
 * to commit.
 */
export const FICTIONAL_EMAIL_DOMAINS: readonly string[] = [
  'example.com',
  'example.org',
  'example.net',
  'example',
  'invalid',
  'localhost',
  'test',
]

/**
 * The fictional email addresses, one per name per reserved domain.
 *
 * Derived rather than listed so a new name or a new reserved domain widens the
 * set in one place, and so no hand-typed entry can drift onto a domain that is
 * actually registered.
 */
export const FICTIONAL_EMAILS: readonly string[] =
  FICTIONAL_PERSON_NAMES.flatMap(name => {
    const local = name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, '.')
    return FICTIONAL_EMAIL_DOMAINS.map(domain => `${local}@${domain}`)
  })

/**
 * The canned values a NEGATIVE fixture uses: shaped like a real identity so a
 * scanner fires on them, naming nobody.
 *
 * The rosters above are what PASSES. A test that proves a tier FIRES needs the
 * opposite, and inventing one per test is how a real maintainer's name lands
 * in a fixture by accident - the drift the rosters exist to stop. So the
 * fail-side values are canonical too.
 *
 * `Realname Person` is two capitalised words, satisfying a name-shape test,
 * and reads as a placeholder to any human.
 *
 * The address is the one asymmetric case. A value that TRIPS the email tier
 * must sit on a registrable domain, which is precisely what must not be
 * committed - so there is no safe fail-side address, and this one is safe
 * instead: `notareal.invalid` sits under the RFC 6761 reserved `invalid`, so
 * it is unreachable by construction. Reach for it when a fixture needs an
 * address-SHAPED string. A test that must prove the email tier FIRES writes a
 * registrable-looking literal inline, in a file carrying
 * `real-identity: allow-file`.
 */
export const PLACEHOLDER_REAL_NAME = 'Realname Person'
export const PLACEHOLDER_REAL_LOGIN = 'realdev'
export const PLACEHOLDER_FIXTURE_DOMAIN = 'notareal.invalid'
export const PLACEHOLDER_REAL_EMAIL = `${PLACEHOLDER_REAL_LOGIN}@${PLACEHOLDER_FIXTURE_DOMAIN}`

/**
 * The placeholder home directory a fixture path uses.
 *
 * A committed absolute path under a real home leaks the operator's username.
 * `vowen/personal-path-placeholders` and `no-private-path-in-source` enforce
 * that separately; this is the value they expect to see instead.
 */
export const PLACEHOLDER_HOME_DIR = '/Users/example-user'

/**
 * Shortest identity worth matching.
 *
 * A three-character git name would hit inside ordinary words and turn every
 * fixture into a finding. Below this the scan says nothing rather than
 * guessing.
 */
export const MIN_IDENTITY_LENGTH = 4

/**
 * One real identity found in a test fixture.
 */
export interface IdentityFinding {
  readonly identity: string
  readonly lineNumber: number
  readonly line: string
}

/**
 * The distinct identity strings worth scanning for, from raw git values.
 *
 * Takes the git user name and email verbatim and reduces them to what could
 * appear in a fixture: the name, and the email's local part with any `+tag`
 * dropped. Emptied of anything too short to match safely, lowercased, deduped.
 */
export function identityCandidates(
  raw: ReadonlyArray<string | undefined>,
): string[] {
  const out = new Set<string>()
  for (let i = 0, { length } = raw; i < length; i += 1) {
    const value = (raw[i] ?? '').trim().toLowerCase()
    if (!value) {
      continue
    }
    // An email contributes its local part, before any +tag.
    const local = value.includes('@')
      ? value.slice(0, value.indexOf('@'))
      : value
    const bare = local.includes('+')
      ? local.slice(0, local.indexOf('+'))
      : local
    if (
      bare.length >= MIN_IDENTITY_LENGTH &&
      !FICTIONAL_LOGINS.includes(bare)
    ) {
      out.add(bare)
    }
  }
  return [...out]
}

/**
 * Marker that opts one line out, for a test whose SUBJECT is a real identity -
 * the git-identity plumbing itself has to name one somewhere.
 */
export const IDENTITY_ALLOW_LINE = 'real-identity: allow'

/**
 * Marker that opts a whole file out.
 */
export const IDENTITY_ALLOW_FILE = 'real-identity: allow-file'

/**
 * The lines in `content` naming one of `identities`.
 *
 * Word-boundary matched, so a login inside a longer token is not a hit, and one
 * finding per LINE: an email address in a fixture is one finding rather than
 * one per substring.
 */
export function scanRealIdentities(
  content: string,
  identities: readonly string[],
): IdentityFinding[] {
  if (!identities.length || content.includes(IDENTITY_ALLOW_FILE)) {
    return []
  }
  const lower = content.toLowerCase()
  const active: Array<{ identity: string; re: RegExp }> = []
  for (let j = 0, jlen = identities.length; j < jlen; j += 1) {
    const identity = identities[j]!
    if (!lower.includes(identity.toLowerCase())) {
      continue
    }
    // Escaped: a git name can carry regex metacharacters.
    const escaped = identity.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    active.push({
      identity,
      // oxlint-disable-next-line vowen/require-regex-comment -- word-boundary identity matcher escaped above.
      re: new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, 'iu'),
    })
  }
  if (active.length === 0) {
    return []
  }
  const findings: IdentityFinding[] = []
  const lines = content.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.includes(IDENTITY_ALLOW_LINE)) {
      continue
    }
    for (let j = 0, jlen = active.length; j < jlen; j += 1) {
      const entry = active[j]!
      if (entry.re.test(line)) {
        findings.push({
          identity: entry.identity,
          line: line.trim(),
          lineNumber: i + 1,
        })
        break
      }
    }
  }
  return findings
}

/**
 * The Fix line for a finding set.
 */
export const IDENTITY_FIX = [
  `Fix: use a fictional login - ${FICTIONAL_LOGINS.join(', ')} -`,
  `a fictional person name - ${FICTIONAL_PERSON_NAMES.join(', ')} -`,
  `and an address on a reserved domain - ${FICTIONAL_EMAIL_DOMAINS.join(', ')}.`,
  `Or mark the line \`${IDENTITY_ALLOW_LINE}\` when the test's subject IS a real identity.`,
].join(' ')
