export const PAPER_OVER_RE =
  /\b(?<!\b(?:a|an|the|my|our|your|this|that)\s+)paper(?:ed|ing|s)?\s+over\b/i

export const SEAM_RE = /\bseams?\b/i

export const WEDGE_RE = /\bwedge[sd]?\b/i

export const SHOP_METAPHOR_RE = new RegExp(
  [PAPER_OVER_RE, SEAM_RE, WEDGE_RE].map(pattern => pattern.source).join('|'),
  'i',
)

// Match policy metaphors after a repository-domain word, excluding identifiers and file paths.
export const REPOSITORY_LAW_RE =
  /(?<![\w./-])(?:repository|repo|settings|tooling|workflow|CI|vowen|configuration)\s+laws?\b(?![\w/-]|\.[a-z\d])/i
