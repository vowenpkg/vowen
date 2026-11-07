export const CRATES_TOKEN_LIFETIME_MS = 8 * 60 * 60 * 1000
export const CRATES_TOKEN_REQUEST_TIMEOUT_MS = 120_000

export interface CratesTokenTransport {
  deadline: number
  publicKey: string
  label: string
  expiresAt: string
}

export interface CratesTokenInput {
  crates: string[]
  transport?: CratesTokenTransport | undefined
}

function validCratesNames(crates: unknown): boolean {
  return !(
    !Array.isArray(crates) ||
    crates.length === 0 ||
    crates.length > 100 ||
    !crates.every(
      crate =>
        typeof crate === 'string' &&
        /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(crate),
    ) ||
    new Set(crates).size !== crates.length
  )
}
export interface CratesConfigurePublisherInput {
  crate: string
  // An empty name configures an ungated publish (crates.io stores null).
  environmentName: string
  repositoryName: string
  repositoryOwner: string
  workflowFilename: string
}

export function validCratesConfigurePublisherInput(
  value: Record<string, unknown>,
): boolean {
  const keys = Object.keys(value).toSorted()
  return (
    keys.length === 5 &&
    keys.every(key =>
      [
        'crate',
        'environmentName',
        'repositoryName',
        'repositoryOwner',
        'workflowFilename',
      ].includes(key),
    ) &&
    validCratesNames([value['crate']]) &&
    typeof value['environmentName'] === 'string' &&
    value['environmentName'].length <= 255 &&
    typeof value['repositoryName'] === 'string' &&
    /^[A-Za-z0-9][\w.-]{0,219}$/u.test(value['repositoryName']) &&
    typeof value['repositoryOwner'] === 'string' &&
    /^[A-Za-z0-9][\w.-]{0,219}$/u.test(value['repositoryOwner']) &&
    typeof value['workflowFilename'] === 'string' &&
    /^[A-Za-z0-9._-]{1,255}\.(?:ya?ml)$/u.test(value['workflowFilename']) &&
    !value['workflowFilename'].includes('/')
  )
}

export function validCratesTokenInput(value: Record<string, unknown>): boolean {
  if (
    Object.keys(value).some(key => key !== 'crates' && key !== 'transport') ||
    !validCratesNames(value['crates'])
  ) {
    return false
  }
  const transport = value['transport']
  if (transport === undefined) {
    return true
  }
  if (typeof transport !== 'object' || transport === null) {
    return false
  }
  const record = transport as Record<string, unknown>
  return (
    Object.keys(record).length === 4 &&
    Number.isSafeInteger(record['deadline']) &&
    typeof record['publicKey'] === 'string' &&
    record['publicKey'].length < 1024 &&
    typeof record['label'] === 'string' &&
    /^[a-f0-9]{64}$/u.test(record['label']) &&
    typeof record['expiresAt'] === 'string' &&
    Number.isFinite(Date.parse(record['expiresAt']))
  )
}
