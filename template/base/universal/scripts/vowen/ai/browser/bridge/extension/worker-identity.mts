declare const KEEL_BROWSER_WORKER_SOURCE_FINGERPRINT: string

export function browserWorkerSourceFingerprint(): string {
  if (
    typeof KEEL_BROWSER_WORKER_SOURCE_FINGERPRINT !== 'string' ||
    !/^[a-f\d]{64}$/u.test(KEEL_BROWSER_WORKER_SOURCE_FINGERPRINT)
  ) {
    throw new Error('BROWSER_WORKER_IDENTITY_MISSING')
  }
  return KEEL_BROWSER_WORKER_SOURCE_FINGERPRINT
}
