const COMMIT_FAILURE_MAX_LINES = 6
const COMMIT_FAILURE_MAX_CHARS = 1200
// Match structured runtime errors, hook rejection wording, and cross-tool failure marks.
const COMMIT_FAILURE_MARKER_RE =
  /\b(?:error|fatal)\s*:|\b(?:blocked|denied|refusing|rejected)\b|[✖×]/i
// Skip only known process wrappers and Node's version footer.
const COMMIT_FAILURE_FOOTER_RE =
  /^(?:\s*ELIFECYCLE\b|\s*ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL\b|\s*Node v\d|\s*Node\.js v\d)/i

/**
 * Select a bounded, useful diagnostic from a failed commit's combined output.
 */
export function commitFailureSummary(
  output: string,
  options: { metadata?: string | undefined } = {},
): string {
  const { metadata = '' } = options
  const lines = output.split(/\r?\n/).map(line => line.trimEnd())
  const markerIndex = lines.findIndex(line =>
    COMMIT_FAILURE_MARKER_RE.test(line),
  )
  const selected = (markerIndex < 0 ? lines : lines.slice(markerIndex))
    .filter(line => line.trim() && !COMMIT_FAILURE_FOOTER_RE.test(line))
    .slice(0, COMMIT_FAILURE_MAX_LINES)
  const summary = selected.join('\n').slice(0, COMMIT_FAILURE_MAX_CHARS).trim()
  return (
    summary ||
    metadata.trim().slice(0, COMMIT_FAILURE_MAX_CHARS) ||
    'Git commit failed without diagnostic output.'
  )
}
