/**
 * @file The `integrity` field accessor for an external-tools.json entry.
 *   `IntegrityWithProvenance` in .vowen/scripts/lib/external-tools-schema.mts
 *   models the field as EITHER the SRI string itself or an object
 *   `{ value, src?, date? }` whose `value` is that SRI string; `src`/`date` are
 *   audit provenance the download path does not consume. Every caller that
 *   wants the string it can hand to a downloader goes through
 *   `integrityValue`.
 *   Zero imports on purpose. Two distribution channels read this module — the
 *   `.vowen/scripts/` CLIs and the `.claude/hooks/vowen/setup-security-tools`
 *   hook — and the hook pays module-eval cost on every tool event, so the
 *   accessor must not drag in the TypeBox schema module that defines the shape
 *   it reads.
 */

/**
 * The object form of an `integrity` field: the SRI string plus the audit
 * provenance recording where it was fetched from and when it was pinned.
 */
export interface IntegrityProvenance {
  value: string
  src?: string | undefined
  date?: string | undefined
}

/**
 * An `integrity` field as it appears on a platform entry: the bare SRI string,
 * the provenance object, or absent.
 */
export type IntegrityField = string | IntegrityProvenance | undefined

/**
 * Extract the SRI string from an `integrity` field that may be a bare string or
 * a provenance object. Returns the SRI string, or `undefined` when the field is
 * absent.
 */
export function integrityValue(integrity: IntegrityField): string | undefined {
  if (typeof integrity === 'string') {
    return integrity
  }
  return integrity?.value
}
