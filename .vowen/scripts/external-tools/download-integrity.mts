export function toolDownloadIntegrity(
  integrity: string,
): { sha256: string } | { integrity: string } {
  const match =
    /^(?<algorithm>sha256|sha512)-(?<digest>[A-Za-z0-9+/]+={0,2})$/u.exec(
      integrity,
    )
  const algorithm = match?.groups?.['algorithm']
  const digest = match?.groups?.['digest']
  if (!algorithm || !digest) {
    throw new Error(
      'Unsupported tool download integrity. Provide one SHA256 or SHA512 SRI digest from the pinned release.',
    )
  }
  const decoded = Buffer.from(digest, 'base64')
  if (
    decoded.length !== (algorithm === 'sha256' ? 32 : 64) ||
    decoded.toString('base64') !== digest
  ) {
    throw new Error(
      'Invalid tool download integrity digest. Provide a complete canonical SHA256 or SHA512 SRI digest.',
    )
  }
  return algorithm === 'sha256'
    ? { sha256: decoded.toString('hex') }
    : { integrity }
}
