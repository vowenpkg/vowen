/*
 * @file The vowen's SAFE PLACEHOLDER VALUE vocabulary, and the recognizer that
 *   tells a sanctioned placeholder apart from a credential-shaped literal
 *   nobody vouched for.
 *
 *   A placeholder has to satisfy two readers at once. A HUMAN must see "this is
 *   fake" at a glance, and GITHUB's server-side secret scanning, which the
 *   vowen does not control and cannot configure, must not see a credential.
 *   The vocabulary below is the shape that satisfies both: counting-up digits
 *   (`0123456789`), alphabet runs (`abcdef…`), a repeated short unit
 *   (`1234` `1234`, `abc123` `abc123`), or a spelled marker word (`example`,
 *   `dummy`, `fake`).
 *
 *   Why a run defeats a scanner. A vendor credential detector earns its low
 *   false-positive rate from a checksum (GitHub's `ghp_`/`ghs_` family, npm's
 *   `npm_` format) or from a high-entropy body. A counting-up or alphabet-run
 *   body fails the checksum and reads as low entropy, so it is not a match.
 *   That is why `ghp_abcdefghijklmnopqrstuvwxyz0123456789` has pushed to
 *   GitHub from this repo for as long as the fixture has existed.
 *
 *   Where the two readers CONFLICT, see `nonNilUuidInCredentialContext`. A
 *   bare UUID has no prefix and no checksum, so the detector keys on the
 *   surrounding URL instead, and every well-formed hex UUID matches, counting
 *   up or not. That shape gets the RFC 9562 nil UUID and carries its meaning
 *   in the identifier rather than in the digits.
 *
 *   Doctrine: `docs/vowen/agents.md/safe-placeholder-values.md`.
 */

// Marker words that spell "not real" in plain language. `example` and
// `example.com` are RFC 2606 reserved, so they can never name a live host.
export const PLACEHOLDER_MARKER_WORDS: readonly string[] = [
  'changeme',
  'dummy',
  'example',
  'fake',
  'notreal',
  'placeholder',
  'redacted',
]

// Short units the vowen repeats to fill a credential body to its required
// length. Two repeats is the signal; one is just a substring.
export const PLACEHOLDER_REPEAT_UNITS: readonly string[] = [
  '1234',
  'abcd',
  'abc123',
]

// The RFC 9562 nil UUID. The sanctioned stand-in for any UUID that sits in a
// credential position, where a counting-up UUID trips GitHub push protection.
export const NIL_UUID = '00000000-0000-0000-0000-000000000000'

// Shortest ascending run that reads as deliberate rather than coincidental.
// `abcdef` and `123456` are unmistakable; `abc` shows up inside real words.
export const MIN_ASCENDING_RUN = 6

// Shortest single-character repeat that reads as filler: `aaaaaa`, `000000`.
// Six, not four, because this rule can EXEMPT a real credential. In a random
// base62 token a four-character repeat turns up about once every 7000 tokens,
// which is far too often for a control that decides whether a secret is
// reported. At six the odds are about one in thirty million.
export const MIN_CHARACTER_REPEAT = 6

// A URL path that puts a bare token where a UUID would sit. GitHub's npm
// detector keys on this context, so a UUID here is read as a credential no
// matter how synthetic its digits look.
// oxlint-disable-next-line vowen/require-regex-comment -- documented above
const CREDENTIAL_UUID_CONTEXT_RE =
  /\/-\/npm\/v1\/tokens\/token\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i

// A PEM armor header, with whatever follows captured so a bodyless header can
// be told apart from a header wrapping real base64 key material.
// oxlint-disable-next-line vowen/require-regex-comment -- documented above
const PEM_HEADER_RE = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----([\s\S]*)/

// A base64url run long enough to be a JWT segment.
// oxlint-disable-next-line vowen/require-regex-comment -- documented above
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/

/**
 * The decoded text of every base64url segment in the first JWT found in
 * `text`, or an empty array when there is none.
 *
 * A JWT hides its placeholder signal inside base64: the canonical example token
 * carries `{"sub":"1234567890"}`, whose counting-up run is invisible until the
 * segment is decoded. Judging the encoded form would flag it as an unvouched
 * credential, so the recognizer decodes first.
 */
export function decodeJwtSegments(text: string): string[] {
  const match = JWT_RE.exec(text)
  if (!match) {
    return []
  }
  const out: string[] = []
  const segments = match[0].split('.')
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const segment = segments[i]!
    if (!segment) {
      continue
    }
    try {
      out.push(Buffer.from(segment, 'base64url').toString('utf8'))
    } catch {
      // A segment that is not decodable carries no signal to read.
    }
  }
  return out
}

/**
 * True when `text` contains a consecutive ascending run of at least
 * {@link MIN_ASCENDING_RUN} digits or letters, the vowen's primary
 * "counting up" placeholder signal.
 */
export function hasAscendingRun(text: string): boolean {
  const lower = text.toLowerCase()
  let run = 1
  for (let i = 1, { length } = lower; i < length; i += 1) {
    const previous = lower.charCodeAt(i - 1)
    const current = lower.charCodeAt(i)
    const bothDigits = isDigitCode(previous) && isDigitCode(current)
    const bothLetters = isLetterCode(previous) && isLetterCode(current)
    if ((bothDigits || bothLetters) && current === previous + 1) {
      run += 1
      if (run >= MIN_ASCENDING_RUN) {
        return true
      }
    } else {
      run = 1
    }
  }
  return false
}

/**
 * True when `text` repeats one of {@link PLACEHOLDER_REPEAT_UNITS} back to
 * back, or repeats a single character at least {@link MIN_CHARACTER_REPEAT}
 * times. Both are filler shapes: `abc123abc123`, `aaaa`, and the nil UUID's
 * `0000` groups.
 */
export function hasRepeatedUnit(text: string): boolean {
  const lower = text.toLowerCase()
  for (let i = 0, { length } = PLACEHOLDER_REPEAT_UNITS; i < length; i += 1) {
    const unit = PLACEHOLDER_REPEAT_UNITS[i]!
    if (lower.includes(unit.repeat(2))) {
      return true
    }
  }
  let run = 1
  for (let i = 1, { length } = lower; i < length; i += 1) {
    if (lower[i] === lower[i - 1] && isAlphanumeric(lower[i]!)) {
      run += 1
      if (run >= MIN_CHARACTER_REPEAT) {
        return true
      }
    } else {
      run = 1
    }
  }
  return false
}

function isAlphanumeric(char: string): boolean {
  const code = char.charCodeAt(0)
  return isDigitCode(code) || isLetterCode(code)
}

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57
}

function isLetterCode(code: number): boolean {
  return code >= 97 && code <= 122
}

/**
 * True when every PEM private-key header in `text` is a bare header with no
 * base64 body under it.
 *
 * A header alone names a format; it unlocks nothing. Tests that assert a
 * scanner notices PEM armor need the header string and nothing else, so the
 * bodyless form is the sanctioned placeholder for this shape.
 */
export function isPemHeaderOnly(text: string): boolean {
  const match = PEM_HEADER_RE.exec(text)
  if (!match) {
    return false
  }
  // Real key material is a long unbroken base64 run on the lines that follow.
  return !/[A-Za-z0-9+/]{40,}/.test(match[1] ?? '')
}

/**
 * True when a scanner hit is a sanctioned placeholder rather than a credential.
 *
 * `matched` is the substring a secret pattern matched, and `following` is the
 * text after it. Judging `matched` alone keeps the decision precise, because a
 * marker word elsewhere in the file must never exempt a real credential. PEM
 * armor is the exception that needs `following`: the pattern matches only the
 * header, and whether key material sits under it is the whole question.
 */
export function isSafePlaceholderMatch(
  matched: string,
  following?: string | undefined,
): boolean {
  if (matched.startsWith('-----BEGIN')) {
    return isPemHeaderOnly(`${matched}${following ?? ''}`)
  }
  return isSafePlaceholderValue(matched)
}

/**
 * True when `text` carries one of the vowen's sanctioned placeholder signals,
 * so a credential-shaped literal inside it is understood to be synthetic.
 *
 * The signal may be spelled (`example`), counted (`abcdef`, `123456`),
 * repeated (`abc123abc123`, `0000`), encoded inside a JWT segment, or implied
 * by a PEM header carrying no key body.
 */
export function isSafePlaceholderValue(text: string): boolean {
  const lower = text.toLowerCase()
  for (let i = 0, { length } = PLACEHOLDER_MARKER_WORDS; i < length; i += 1) {
    if (lower.includes(PLACEHOLDER_MARKER_WORDS[i]!)) {
      return true
    }
  }
  if (hasAscendingRun(text) || hasRepeatedUnit(text)) {
    return true
  }
  if (isPemHeaderOnly(text)) {
    return true
  }
  const segments = decodeJwtSegments(text)
  for (let i = 0, { length } = segments; i < length; i += 1) {
    const segment = segments[i]!
    if (hasAscendingRun(segment) || hasRepeatedUnit(segment)) {
      return true
    }
  }
  return false
}

/**
 * The UUID in `text` that sits in a credential URL position and is NOT the nil
 * UUID, or undefined when there is none.
 *
 * This is the one shape where the human reader and GitHub's scanner genuinely
 * disagree. A counting-up UUID is the clearest possible signal to a person and
 * is still a well-formed hex UUID to the detector, which keys on the
 * surrounding `/-/npm/v1/tokens/` path rather than on the value. Only a
 * standard sentinel reads as a placeholder to both, so this position takes
 * {@link NIL_UUID} and lets the surrounding identifier carry the meaning.
 */
export function nonNilUuidInCredentialContext(
  text: string,
): string | undefined {
  const match = CREDENTIAL_UUID_CONTEXT_RE.exec(text)
  if (!match) {
    return undefined
  }
  const uuid = match[1]!
  return uuid.toLowerCase() === NIL_UUID ? undefined : uuid
}
