/**
 * @file Line splitting for command output. `@fleet/lib`'s
 *   `strings/lines` is a build stub that throws, so importing it broke its
 *   callers at runtime rather than at build.
 */

// Git on Windows and msys emit CRLF, and a bare split leaves a trailing \r
// that throws off every downstream `includes` and match check.
export function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split(/\r?\n/)
}
