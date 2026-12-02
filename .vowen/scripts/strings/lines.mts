/**
 * @file Line splitting for command output, including CRLF normalization.
 */

// Git on Windows and msys emit CRLF, and a bare split leaves a trailing \r
// that throws off every downstream `includes` and match check.
export function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split(/\r?\n/)
}
