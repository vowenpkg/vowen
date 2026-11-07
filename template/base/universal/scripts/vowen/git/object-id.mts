// Git object IDs are full lowercase hexadecimal SHA-1 (40) or SHA-256 (64), never abbreviated.
const GIT_OBJECT_ID_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u

export function isGitObjectId(value: unknown): value is string {
  return typeof value === 'string' && GIT_OBJECT_ID_PATTERN.test(value)
}
